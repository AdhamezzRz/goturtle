import { eq, inArray } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { cairoToday } from '../src/db/helpers';
import { addDays } from '../src/modules/couriers/workforce.util';
import { OrderWorkflowService } from '../src/modules/orders/order-workflow.service';
import type { TestContext } from './helpers';
import { bearer, bootTestApp, createTestBrand, customerTokenFor, orderBody, zoneId } from './ops-factories';
import { assertBalanced, moneyHero, STAFF_ACTOR } from './money-factories';
import { API, resetMoney2, setMoney2 } from './money2-factories';

type Staff = Awaited<ReturnType<TestContext['as']>>;

describe('Money v1.2 — delivery time slots (e2e)', () => {
  let t: TestContext;
  let admin: Staff;
  let nasr: string;
  let maadi: string;
  const tomorrow = addDays(cairoToday(), 1);
  const slotIds: string[] = [];

  beforeAll(async () => {
    t = await bootTestApp();
    admin = await t.as('admin');
    nasr = await zoneId(t, 'CAI-NASR');
    maadi = await zoneId(t, 'CAI-MAADI');
    await resetMoney2(t);
  });
  afterAll(async () => {
    if (slotIds.length) {
      await t.db.delete(s.orderSlots).where(inArray(s.orderSlots.slotId, slotIds));
      await t.db.delete(s.deliverySlots).where(inArray(s.deliverySlots.id, slotIds));
    }
    await resetMoney2(t);
    await t.close();
  });

  const slot = async (body: Record<string, unknown>) => {
    const res = await admin.post(`${API}/time-slots`).send({ zoneId: nasr, capacity: 10, ...body });
    if (res.status !== 201) throw new Error(`slot failed: ${res.status} ${JSON.stringify(res.body)}`);
    slotIds.push(res.body.id);
    return res.body as { id: string; label: string };
  };

  it('manages windows per zone and validates them', async () => {
    const a = await slot({ zoneId: maadi, start: '08:00', end: '09:30', priceCents: 0, weekdays: [0, 1, 2, 3, 4, 5, 6] });
    expect(a).toMatchObject({ start: '08:00', end: '09:30', capacity: 10, label: '8 am – 9:30 am' });
    const overlap = await admin.post(`${API}/time-slots`).send({ zoneId: maadi, start: '09:00', end: '10:00' });
    expect(overlap.status).toBe(409);
    expect(overlap.body.code).toBe('SLOT_OVERLAP');
    expect((await admin.post(`${API}/time-slots`).send({ zoneId: maadi, start: '11:00', end: '10:00' })).body.code).toBe('INVALID_WINDOW');
    expect((await admin.post(`${API}/time-slots`).send({ zoneId: 'nope', start: '11:00', end: '12:00' })).body.code).toBe('INVALID_ZONE');
    expect((await admin.post(`${API}/time-slots`).send({ zoneId: maadi, start: '25:00', end: '26:00' })).status).toBe(400);

    const upd = await admin.patch(`${API}/time-slots/${a.id}`).send({ capacity: 4, priceCents: 1500 });
    expect(upd.body).toMatchObject({ capacity: 4, priceCents: 1500 });
    const list = await admin.get(`${API}/time-slots?zoneId=${maadi}`);
    expect(list.body.data.find((x: { id: string }) => x.id === a.id)).toMatchObject({ zone: { id: maadi } });

    const day = await admin.put(`${API}/time-slots/${a.id}/days/${tomorrow}`).send({ isClosed: true });
    expect(day.status).toBe(200);
    const avail = await admin.get(`${API}/time-slots/availability?zoneId=${maadi}&days=2`);
    const tm = avail.body.days.find((d: { day: string }) => d.day === tomorrow).slots.find((x: { slotId: string }) => x.slotId === a.id);
    expect(tm).toMatchObject({ closed: true, open: false, reason: 'CLOSED' });

    const del = await admin.delete(`${API}/time-slots/${a.id}`);
    expect(del.body).toMatchObject({ ok: true, deactivated: false });
  });

  it('only network managers edit windows; brands read availability, heroes and strangers cannot', async () => {
    const dispatcher = await t.as('dispatcher');
    expect((await dispatcher.post(`${API}/time-slots`).send({ zoneId: nasr, start: '06:00', end: '07:00' })).status).toBe(403);
    expect((await dispatcher.get(`${API}/time-slots/board`)).status).toBe(200);
    const brand = await t.as('brandNile');
    expect((await brand.get(`${API}/time-slots/availability?zoneId=${nasr}`)).status).toBe(200);
    expect((await brand.get(`${API}/time-slots`)).status).toBe(403);
    expect((await brand.get(`${API}/time-slots/board`)).status).toBe(403);
    expect((await (await t.as('hero1')).get(`${API}/time-slots/availability?zoneId=${nasr}`)).status).toBe(403);
    expect((await t.http().get(`${API}/time-slots/availability?zoneId=${nasr}`)).status).toBe(401);
  });

  it('brand books a priced window: capacity counts, the order is re-priced with its own line, another brand cannot touch it', async () => {
    const w = await slot({ start: '10:00', end: '13:00', capacity: 5, priceCents: 2000 });
    const brand = await createTestBrand(t);
    const agent = await brand.login();
    const o = (await agent.post(`${API}/orders`).send(orderBody())).body;
    const res = await agent.put(`${API}/time-slots/orders/${o.id}`).send({ slotId: w.id, day: tomorrow });
    expect(res.status).toBe(200);
    expect(res.body.booking).toMatchObject({ slotId: w.id, day: tomorrow, feeCents: 2000, source: 'BRAND', changes: 0 });

    const order = (await agent.get(`${API}/orders/${o.id}`)).body;
    expect(order.extraFeesCents).toBe(o.extraFeesCents + 2000);
    expect(order.totalFeesCents).toBe(o.totalFeesCents + 2000 + 280); // + 14% VAT
    expect(order.fees.breakdown.find((b: { key: string }) => b.key === 'slot')).toMatchObject({ cents: 2000 });
    expect(order.scheduledDate).toBe(tomorrow);

    const avail = await agent.get(`${API}/time-slots/availability?orderId=${o.id}`);
    expect(avail.body.days.find((d: { day: string }) => d.day === tomorrow).slots.find((x: { slotId: string }) => x.slotId === w.id)).toMatchObject({ booked: 1, remaining: 4 });

    const other = await (await createTestBrand(t)).login();
    expect((await other.put(`${API}/time-slots/orders/${o.id}`).send({ slotId: w.id, day: tomorrow })).status).toBe(404);
    expect((await other.get(`${API}/time-slots/availability?orderId=${o.id}`)).status).toBe(404);

    const wrongZone = await slot({ zoneId: maadi, start: '13:00', end: '16:00' });
    expect((await agent.put(`${API}/time-slots/orders/${o.id}`).send({ slotId: wrongZone.id, day: tomorrow })).body.code).toBe('SLOT_WRONG_ZONE');
    expect((await agent.put(`${API}/time-slots/orders/${o.id}`).send({ slotId: w.id, day: addDays(tomorrow, 60) })).body.code).toBe('SLOT_DAY_OUT_OF_RANGE');

    // Removing the window frees the place and drops the fee again.
    const un = await agent.delete(`${API}/time-slots/orders/${o.id}`);
    expect(un.status).toBe(200);
    const back = (await agent.get(`${API}/orders/${o.id}`)).body;
    expect(back.totalFeesCents).toBe(o.totalFeesCents);
    const [day] = await t.db.select().from(s.deliverySlotDays).where(eq(s.deliverySlotDays.slotId, w.id));
    expect(day.booked).toBe(0);
  });

  it('never overbooks a window under concurrent bookings', async () => {
    const w = await slot({ start: '13:00', end: '16:00', capacity: 3 });
    const brand = await createTestBrand(t);
    const agent = await brand.login();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await agent.post(`${API}/orders`).send(orderBody())).body.id);
    const results = await Promise.all(ids.map((id) => agent.put(`${API}/time-slots/orders/${id}`).send({ slotId: w.id, day: tomorrow })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'SLOT_FULL')).toBe(true);
    const [day] = await t.db.select().from(s.deliverySlotDays).where(eq(s.deliverySlotDays.slotId, w.id));
    expect(day.booked).toBe(3);

    // Cancelling a booked order frees its place.
    const booked = results.findIndex((r) => r.status === 200);
    expect((await agent.post(`${API}/orders/${ids[booked]}/cancel`).send({ reason: 'test' })).status).toBe(200);
    const [after] = await t.db.select().from(s.deliverySlotDays).where(eq(s.deliverySlotDays.slotId, w.id));
    expect(after.booked).toBe(2);
  });

  it('lets the recipient pick and change the window from the tracking page, within the limits', async () => {
    const free = await slot({ start: '16:00', end: '19:00' });
    const free2 = await slot({ start: '19:00', end: '22:00' });
    const paid = await slot({ start: '07:00', end: '09:00', priceCents: 3000 });
    await setMoney2(t, { slotCustomerMaxChanges: 1 });
    const brand = await createTestBrand(t);
    const o = (await (await brand.login()).post(`${API}/orders`).send(orderBody())).body;
    const phone = (await t.db.select({ p: s.orders.recipientPhone }).from(s.orders).where(eq(s.orders.id, o.id)))[0].p;
    const cust = bearer(t, await customerTokenFor(t, phone, o.trackingNumber));

    const opts = await cust.get(`${API}/track/${o.trackingNumber}/slots`);
    expect(opts.status).toBe(200);
    expect(opts.body).toMatchObject({ enabled: true, booking: null, canChange: true, changesLeft: 1 });
    const tm = opts.body.days.find((d: { day: string }) => d.day === tomorrow).slots;
    expect(tm.find((x: { slotId: string }) => x.slotId === paid.id)).toMatchObject({ open: false, reason: 'PAID' });

    expect((await cust.post(`${API}/track/${o.trackingNumber}/slot`).send({ slotId: paid.id, day: tomorrow })).body.code).toBe('SLOT_PAID_NOT_ALLOWED');
    const first = await cust.post(`${API}/track/${o.trackingNumber}/slot`).send({ slotId: free.id, day: tomorrow });
    expect(first.status).toBe(200);
    expect(first.body.booking).toMatchObject({ slotId: free.id, changes: 0 });
    const second = await cust.post(`${API}/track/${o.trackingNumber}/slot`).send({ slotId: free2.id, day: tomorrow });
    expect(second.body.booking).toMatchObject({ slotId: free2.id, changes: 1 });
    expect(second.body.canChange).toBe(false);
    const third = await cust.post(`${API}/track/${o.trackingNumber}/slot`).send({ slotId: free.id, day: tomorrow });
    expect(third.body.code).toBe('SLOT_CHANGE_LIMIT');

    const stranger = bearer(t, await customerTokenFor(t, '+201099999998'));
    expect((await stranger.get(`${API}/track/${o.trackingNumber}/slots`)).status).toBe(404);
    expect((await t.http().get(`${API}/track/${o.trackingNumber}/slots`)).status).toBe(401);
    await resetMoney2(t);
  });

  it('records slot adherence on delivery and shows it on the board and in the report', async () => {
    const w = await slot({ zoneId: maadi, start: '17:00', end: '20:00' });
    const brand = await createTestBrand(t);
    const hero = await moneyHero(t);
    const agent = await brand.login();
    const o = (await agent.post(`${API}/orders`).send(orderBody({ paymentMethod: 'PREPAID', codAmountCents: 0, address: { line: '9 Road 9, Maadi', building: '9' } }))).body;
    await t.db.update(s.orders).set({ zoneId: maadi }).where(eq(s.orders.id, o.id));
    expect((await agent.put(`${API}/time-slots/orders/${o.id}`).send({ slotId: w.id, day: tomorrow })).status).toBe(200);

    const board = await admin.get(`${API}/time-slots/board?day=${tomorrow}&zoneId=${maadi}`);
    const g = board.body.groups.find((x: { slotId: string }) => x.slotId === w.id);
    expect(g.orders.map((x: { id: string }) => x.id)).toContain(o.id);

    const wf = t.app.get(OrderWorkflowService);
    await wf.transition(o.id, 'RECEIVED_AT_HUB', STAFF_ACTOR, { hubId: hero.hubId });
    await wf.transition(o.id, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id });
    await wf.transition(o.id, 'OUT_FOR_DELIVERY', STAFF_ACTOR, { courierId: hero.id });
    expect((await agent.put(`${API}/time-slots/orders/${o.id}`).send({ slotId: w.id, day: addDays(tomorrow, 1) })).body.code).toBe('SLOT_NOT_CHANGEABLE');
    await wf.transition(o.id, 'DELIVERED', STAFF_ACTOR, { courierId: hero.id, delivery: { collectedCents: 0 } }); // today = before the window
    const [b] = await t.db.select().from(s.orderSlots).where(eq(s.orderSlots.orderId, o.id));
    expect(b.adherence).toBe('EARLY');

    const report = await admin.get(`${API}/time-slots/report?from=${cairoToday()}&to=${addDays(tomorrow, 1)}&zoneId=${maadi}`);
    expect(report.status).toBe(200);
    const row = report.body.data.find((r: { startMinute: number }) => r.startMinute === 17 * 60);
    expect(row).toMatchObject({ booked: 1, delivered: 1, early: 1, onTime: 0, onTimePct: 0 });
    await assertBalanced(t);
  });
});
