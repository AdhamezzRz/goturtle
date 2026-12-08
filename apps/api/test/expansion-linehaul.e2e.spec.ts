import { and, eq } from 'drizzle-orm';
import { auditLogs, lhItems, orderEvents } from '../src/db/schema';
import { OrderWorkflowService } from '../src/modules/orders/order-workflow.service';
import { IntercityService } from '../src/modules/linehaul/intercity.service';
import { SettingsService } from '../src/modules/settings/settings.service';
import type { TestContext } from './helpers';
import { bootTestApp, createTestBrand, hubId, orderBody, type Agent } from './ops-factories';
import { moneyHero, reloadOrder, STAFF_ACTOR } from './money-factories';
import { API } from './expansion-factories';

const LH = `${API}/linehaul`;
const ALX_ADDRESS = { line: '22 Fawzy Moaz St, Smouha, Alexandria', building: '22' };

describe('Line-haul & intercity: Alexandria, lanes, transfer manifests (e2e)', () => {
  let t: TestContext;
  let owner: Agent;
  let hub: Agent; // HUB-NSR operator
  let ops: Agent; // no home hub
  let nsr: string;
  let alx: string;
  let seeded: Awaited<ReturnType<IntercityService['seedAlexandria']>>;
  let again: Awaited<ReturnType<IntercityService['seedAlexandria']>>;
  const wf = () => t.app.get(OrderWorkflowService);

  /** An order created by the brand (pickup in Nasr City) and received at HUB-NSR. */
  async function atNasrCity(address: Record<string, unknown> = ALX_ADDRESS) {
    const res = await owner.post(`${API}/orders`).send(orderBody({ address }));
    if (res.status !== 201) throw new Error(`order failed ${res.status} ${JSON.stringify(res.body)}`);
    await wf().transition(res.body.id, 'RECEIVED_AT_HUB', STAFF_ACTOR, { hubId: nsr });
    return reloadOrder(t, res.body.id);
  }

  beforeAll(async () => {
    t = await bootTestApp();
    seeded = await t.app.get(IntercityService).seedAlexandria();
    again = await t.app.get(IntercityService).seedAlexandria();
    owner = await (await createTestBrand(t)).login();
    hub = await t.as('hub');
    ops = await t.as('ops');
    nsr = await hubId(t, 'HUB-NSR');
    alx = await hubId(t, 'HUB-ALX');
  });
  afterAll(() => t.close());

  describe('network and pricing', () => {
    it('opens Alexandria once: city, hub, zones, metros and both lanes', async () => {
      expect(seeded.created).toEqual(expect.arrayContaining(['hub', 'zone ALX-SMOUHA', 'metro CAI', 'metro ALX', 'lane CAI-ALX', 'lane ALX-CAI']));
      expect(again.created).toEqual([]);
      const metros = await owner.get(`${LH}/metros`);
      expect(metros.status).toBe(200);
      const alexandria = metros.body.find((m: any) => m.code === 'ALX');
      expect(alexandria).toMatchObject({ nameAr: 'الإسكندرية', gatewayHub: { code: 'HUB-ALX' }, hubs: [{ code: 'HUB-ALX' }] });
      expect(metros.body.find((m: any) => m.code === 'CAI').hubs.map((h: any) => h.code)).toEqual(expect.arrayContaining(['HUB-GIZ', 'HUB-MAD', 'HUB-NSR', 'HUB-OCT']));
      const lanes = await owner.get(`${LH}/lanes`);
      expect(lanes.body.map((l: any) => [l.origin.code, l.dest.code, l.tier, l.promiseHours])).toEqual([['ALX', 'CAI', 'D', 48], ['CAI', 'ALX', 'D', 48]]);
      // only network managers can open a city or change a lane
      expect((await hub.post(`${LH}/network/alexandria`)).status).toBe(403);
      expect((await owner.patch(`${LH}/lanes/${lanes.body[0].id}`).send({ promiseHours: 24 })).status).toBe(403);
      const admin = await t.as('admin');
      expect((await admin.post(`${LH}/network/alexandria`)).body.created).toEqual([]);
      expect((await admin.patch(`${LH}/lanes/${lanes.body[0].id}`).send({ promiseHours: 2 })).status).toBe(400);
      const upd = await admin.patch(`${LH}/lanes/${lanes.body[0].id}`).send({ promiseHours: 60 });
      expect(upd.body).toMatchObject({ promiseHours: 60 });
      await admin.patch(`${LH}/lanes/${lanes.body[0].id}`).send({ promiseHours: 48 });
    });

    it('prices Cairo → Alexandria on the lane tier and promise; Cairo → Cairo is unchanged', async () => {
      const intercity = await owner.post(`${API}/pricing/quote`).send({ address: 'Smouha, Alexandria', codAmountCents: 50_000 });
      expect(intercity.status).toBe(200);
      expect(intercity.body).toMatchObject({ input: { tier: 'D' }, lane: { originCode: 'CAI', destCode: 'ALX' } });
      expect([48, 72]).toContain(intercity.body.lane.promiseHours);
      const local = await owner.post(`${API}/pricing/quote`).send({ address: 'Makram Ebeid, Nasr City', codAmountCents: 50_000 });
      expect(local.body).toMatchObject({ input: { tier: 'A' }, lane: null });
      expect(intercity.body.quote.totalFeesCents).toBeGreaterThan(local.body.quote.totalFeesCents);
      const express = await owner.post(`${API}/pricing/quote`).send({ address: 'Smouha, Alexandria', serviceLevel: 'EXPRESS' });
      expect(express.status).toBe(422);
      expect(express.body.code).toBe('INTERCITY_SERVICE_LEVEL');

      const res = await owner.post(`${API}/orders`).send(orderBody({ address: ALX_ADDRESS, codAmountCents: 50_000 }));
      expect(res.status).toBe(201);
      const order = await reloadOrder(t, res.body.id);
      expect(order.totalFeesCents).toBe(intercity.body.quote.totalFeesCents);
      expect(order.promisedBy!.getTime() - order.createdAt.getTime()).toBeGreaterThan(47 * 3_600_000);
    });
  });

  describe('routing rule and manifests', () => {
    let a: Awaited<ReturnType<typeof atNasrCity>>;
    let b: Awaited<ReturnType<typeof atNasrCity>>;
    let c: Awaited<ReturnType<typeof atNasrCity>>;
    let extra: Awaited<ReturnType<typeof atNasrCity>>;
    let local: Awaited<ReturnType<typeof atNasrCity>>;
    let manifestId: string;

    beforeAll(async () => {
      a = await atNasrCity();
      b = await atNasrCity({ line: '5 Gleem St, Roushdy, Alexandria' });
      c = await atNasrCity({ line: 'Miami, Asafra, Alexandria' });
      extra = await atNasrCity();
      local = await atNasrCity({ line: '12 Makram Ebeid St, Nasr City', building: '12' });
    });

    it('an intercity parcel cannot go out for delivery while it is still in Cairo', async () => {
      const hero = await moneyHero(t, 'HUB-NSR');
      await expect(wf().transition(a.id, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id })).rejects.toMatchObject({ code: 'INTERCITY_TRANSFER_REQUIRED' });
      // a Cairo parcel is not affected
      await expect(wf().transition(local.id, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id })).resolves.toMatchObject({ status: 'ASSIGNED' });
      await wf().transition(local.id, 'RECEIVED_AT_HUB', STAFF_ACTOR, { hubId: nsr, clearRunsheet: true });
    });

    it('lists the parcels waiting for a transfer, intercity first, with a city filter', async () => {
      const res = await hub.get(`${LH}/manifests/candidates`);
      expect(res.status).toBe(200);
      expect(res.body.origin.code).toBe('HUB-NSR');
      const first = res.body.groups[0];
      expect(first).toMatchObject({ hub: { code: 'HUB-ALX' }, intercity: true, metro: { code: 'ALX' } });
      expect(first.orders.map((o: any) => o.id)).toEqual(expect.arrayContaining([a.id, b.id, c.id, extra.id]));
      const metros = (await ops.get(`${LH}/metros`)).body;
      const cai = metros.find((m: any) => m.code === 'CAI').id;
      const onlyCairo = await hub.get(`${LH}/manifests/candidates?metroId=${cai}`);
      expect(onlyCairo.body.groups.every((g: any) => g.metro?.code === 'CAI')).toBe(true);
      expect((await owner.get(`${LH}/manifests/candidates?hubId=${nsr}`)).status).toBe(403);
    });

    it('opens a manifest with validation and hub scoping', async () => {
      expect((await owner.post(`${LH}/manifests`).send({ destHubId: alx })).status).toBe(403);
      const same = await hub.post(`${LH}/manifests`).send({ destHubId: nsr });
      expect(same.status).toBe(422);
      expect(same.body.code).toBe('SAME_HUB');
      expect((await hub.post(`${LH}/manifests`).send({ destHubId: alx, driverPhone: '123' })).body.code).toBe('INVALID_PHONE');
      expect((await hub.post(`${LH}/manifests`).send({ destHubId: alx, colour: 'red' })).status).toBe(400);
      const otherHub = await hub.post(`${LH}/manifests`).send({ originHubId: alx, destHubId: nsr });
      expect(otherHub.status).toBe(403);
      const res = await hub.post(`${LH}/manifests`).send({ destHubId: alx, vehicleType: 'TRUCK', vehiclePlate: 'abc 1234', driverName: 'Saber Mahmoud', driverPhone: '01012345678' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'OPEN', origin: { code: 'HUB-NSR', metro: { code: 'CAI' } }, dest: { code: 'HUB-ALX' }, intercity: true, vehiclePlate: 'ABC 1234', driverPhone: '+201012345678', bags: [] });
      expect(res.body.code).toMatch(/^TM-\d+/);
      manifestId = res.body.id;
    });

    it('bags parcels: wrong destination, duplicates and other manifests are refused', async () => {
      const scan = await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: a.trackingNumber });
      expect(scan.status).toBe(200);
      expect(scan.body).toMatchObject({ alreadyScanned: false, bag: { status: 'OPEN' }, manifest: { ordersCount: 1, bagsCount: 1 } });
      const bagCode = scan.body.bag.code;
      expect(bagCode).toMatch(/^BG-\d+/);
      expect((await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: a.trackingNumber.toLowerCase() })).body.alreadyScanned).toBe(true);
      const wrong = await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: local.trackingNumber });
      expect(wrong.status).toBe(422);
      expect(wrong.body.code).toBe('WRONG_DESTINATION');
      expect((await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: 'GT-NOPE' })).status).toBe(400);

      // a second bag for the next parcels
      const bag2 = await hub.post(`${LH}/manifests/${manifestId}/bags`);
      expect(bag2.status).toBe(201);
      await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: b.trackingNumber, bagId: bag2.body.code });
      await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: c.trackingNumber });
      const extraScan = await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: extra.trackingNumber });
      // taken back off: it will turn up at Alexandria as an extra
      const removed = await hub.delete(`${LH}/manifests/${manifestId}/items/${extraScan.body.manifest.bags[1].items.find((i: any) => i.orderId === extra.id).id}`);
      expect(removed.status).toBe(200);
      expect(removed.body.ordersCount).toBe(3);

      const other = await hub.post(`${LH}/manifests`).send({ destHubId: alx });
      const dup = await hub.post(`${LH}/manifests/${other.body.id}/scan`).send({ code: a.trackingNumber });
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({ code: 'ON_ANOTHER_MANIFEST', details: { manifest: expect.stringMatching(/^TM-/) } });
      expect((await hub.post(`${LH}/manifests/${other.body.id}/cancel`)).body.status).toBe('CANCELLED');

      // bagged parcels stay out of last-mile dispatch
      const hero = await moneyHero(t, 'HUB-NSR');
      await expect(wf().transition(a.id, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id })).rejects.toMatchObject({ code: 'LINEHAUL_IN_PROGRESS' });

      const sealed = await hub.post(`${LH}/manifests/${manifestId}/bags/${bagCode}/seal`).send({ sealNumber: 's-778899' });
      expect(sealed.body.bags.find((x: any) => x.code === bagCode)).toMatchObject({ status: 'SEALED', sealNumber: 'S-778899' });
      expect((await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: extra.trackingNumber, bagId: bagCode })).body.code).toBe('BAG_SEALED');
    });

    it('dispatches: bags sealed, parcels in transit, the customer sees “on the way”', async () => {
      const res = await hub.post(`${LH}/manifests/${manifestId}/dispatch`).send({ driverName: 'Saber Mahmoud' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'IN_TRANSIT', ordersCount: 3, bagsCount: 2, pending: 3 });
      expect(res.body.dispatchedAt).toBeTruthy();
      expect(res.body.bags.every((x: any) => x.status === 'IN_TRANSIT')).toBe(true);
      const events = await t.db.select().from(orderEvents).where(eq(orderEvents.orderId, a.id));
      expect(events.find((e) => e.reason === 'LINEHAUL_BAGGED')).toMatchObject({ isPublic: false });
      expect(events.find((e) => e.reason === 'LINEHAUL_DEPARTED')).toMatchObject({ isPublic: true, note: expect.stringContaining('Alexandria') });
      expect((await reloadOrder(t, a.id)).status).toBe('RECEIVED_AT_HUB');
      expect((await hub.post(`${LH}/manifests/${manifestId}/dispatch`).send({})).body.code).toBe('MANIFEST_NOT_OPEN');
      expect((await hub.post(`${LH}/manifests/${manifestId}/scan`).send({ code: extra.trackingNumber })).body.code).toBe('MANIFEST_NOT_OPEN');
      const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'manifest.dispatch'), eq(auditLogs.entityId, manifestId)));
      expect(audit).toBeTruthy();
      // the brand sees it on the tracking timeline
      const tracked = await owner.get(`${API}/orders/${a.id}`);
      expect(tracked.status).toBe(200);
    });

    it('receives in Alexandria with discrepancies: damaged, missing and extra', async () => {
      // the Nasr City operator cannot receive at Alexandria
      expect((await hub.post(`${LH}/manifests/${manifestId}/receive`).send({ code: a.trackingNumber })).status).toBe(403);
      const detail = await ops.get(`${LH}/manifests/${manifestId}`);
      const bagCode = detail.body.bags[0].code;
      const bag = await ops.post(`${LH}/manifests/${manifestId}/receive`).send({ code: bagCode });
      expect(bag.body).toMatchObject({ kind: 'BAG', result: 'BAG_RECEIVED', manifest: { status: 'RECEIVING' } });
      const okA = await ops.post(`${LH}/manifests/${manifestId}/receive`).send({ code: a.trackingNumber });
      expect(okA.body).toMatchObject({ kind: 'ORDER', result: 'RECEIVED' });
      expect((await ops.post(`${LH}/manifests/${manifestId}/receive`).send({ code: a.trackingNumber })).body.result).toBe('ALREADY_SCANNED');
      const dmg = await ops.post(`${LH}/manifests/${manifestId}/receive`).send({ code: b.trackingNumber, damaged: true, note: 'Box crushed' });
      expect(dmg.body.result).toBe('DAMAGED');
      const ext = await ops.post(`${LH}/manifests/${manifestId}/receive`).send({ code: extra.trackingNumber });
      expect(ext.body.result).toBe('EXTRA');

      const done = await ops.post(`${LH}/manifests/${manifestId}/complete`);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ status: 'COMPLETED', ordersCount: 3, receivedCount: 2, damagedCount: 1, missingCount: 1, extraCount: 1 });
      expect(done.body.extras.map((i: any) => i.orderId)).toEqual([extra.id]);
      expect((await ops.post(`${LH}/manifests/${manifestId}/receive`).send({ code: c.trackingNumber })).body.code).toBe('MANIFEST_NOT_ARRIVING');

      // arrived parcels now sit at the Alexandria hub and can go out for delivery there
      const ra = await reloadOrder(t, a.id);
      expect(ra).toMatchObject({ status: 'RECEIVED_AT_HUB', hubId: alx });
      expect((await reloadOrder(t, b.id)).tags).toContain('TRANSFER_DAMAGED');
      expect((await reloadOrder(t, extra.id)).hubId).toBe(alx);
      const alexHero = await moneyHero(t, 'HUB-ALX');
      await expect(wf().transition(a.id, 'ASSIGNED', STAFF_ACTOR, { courierId: alexHero.id })).resolves.toMatchObject({ status: 'ASSIGNED' });
      const arrived = await t.db.select().from(orderEvents).where(and(eq(orderEvents.orderId, a.id), eq(orderEvents.reason, 'LINEHAUL_ARRIVED')));
      expect(arrived[0]).toMatchObject({ isPublic: true, hubId: alx });

      // the missing parcel is still in Nasr City on paper, tagged, and can ride the next truck
      const rc = await reloadOrder(t, c.id);
      expect(rc).toMatchObject({ hubId: nsr });
      expect(rc.tags).toContain('TRANSFER_MISSING');
      const [item] = await t.db.select().from(lhItems).where(eq(lhItems.orderId, c.id));
      expect(item.status).toBe('MISSING');
      const again = await hub.get(`${LH}/manifests/candidates`);
      expect(again.body.groups[0].orders.map((o: any) => o.id)).toContain(c.id);
    });

    it('a parcel that is returned while bagged comes off the open manifest', async () => {
      const p = await atNasrCity();
      const m = await hub.post(`${LH}/manifests`).send({ destHubId: alx });
      await hub.post(`${LH}/manifests/${m.body.id}/scan`).send({ code: p.trackingNumber });
      expect((await hub.get(`${LH}/manifests/${m.body.id}`)).body.ordersCount).toBe(1);
      await wf().transition(p.id, 'RETURN_PENDING', STAFF_ACTOR, { reason: 'BRAND_REQUEST' });
      const after = await hub.get(`${LH}/manifests/${m.body.id}`);
      expect(after.body).toMatchObject({ ordersCount: 0 });
      expect(after.body.bags[0].ordersCount).toBe(0);
      expect((await hub.post(`${LH}/manifests/${m.body.id}/dispatch`).send({})).body.code).toBe('MANIFEST_EMPTY');
    });

    it('lists manifests by status, hub direction and city', async () => {
      const metros = (await ops.get(`${LH}/metros`)).body;
      const alxMetro = metros.find((m: any) => m.code === 'ALX').id;
      const byCity = await ops.get(`${LH}/manifests?metroId=${alxMetro}&status=COMPLETED`);
      expect(byCity.body.data.map((m: any) => m.id)).toContain(manifestId);
      expect(byCity.body.counts.COMPLETED).toBeGreaterThanOrEqual(1);
      const inbound = await ops.get(`${LH}/manifests?hubId=${alx}&direction=inbound`);
      expect(inbound.body.data.every((m: any) => m.destHubId === alx)).toBe(true);
      const outbound = await ops.get(`${LH}/manifests?hubId=${alx}&direction=outbound`);
      expect(outbound.body.data).toHaveLength(0);
      expect((await owner.get(`${LH}/manifests`)).status).toBe(403);
      const ov = await hub.get(`${LH}/manifests/overview`);
      expect(ov.body).toMatchObject({ hubId: nsr, waiting: expect.any(Number) });
      expect(ov.body.waiting).toBeGreaterThanOrEqual(1);
    });

    it('with the rule switched off an intercity parcel may leave directly', async () => {
      const settings = t.app.get(SettingsService);
      await settings.set('expansion', { enforceIntercityTransfer: false }, null);
      try {
        const p = await atNasrCity();
        const hero = await moneyHero(t, 'HUB-NSR');
        await expect(wf().transition(p.id, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id })).resolves.toMatchObject({ status: 'ASSIGNED' });
      } finally {
        await settings.set('expansion', { enforceIntercityTransfer: true }, null);
      }
    });
  });
});
