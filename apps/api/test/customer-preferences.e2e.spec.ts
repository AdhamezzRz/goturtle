import { and, eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { SettingsService } from '../src/modules/settings/settings.service';
import type { TestContext } from './helpers';
import { bootTestApp, orderBody } from './ops-factories';
import { moneyHero } from './money-factories';
import { API, assignTo, customerOf, cxBrand, cxOrder, cxPhone, local, waitFor } from './customer-factories';

describe('Customer experience — delivery preferences (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof cxBrand>>;
  let other: Awaited<ReturnType<typeof cxBrand>>;
  let hero: Awaited<ReturnType<typeof moneyHero>>;

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await cxBrand(t);
    other = await cxBrand(t);
    hero = await moneyHero(t);
  });
  afterAll(() => t.close());

  const prefsEvents = (orderId: string) => t.db.select().from(s.orderEvents).where(and(eq(s.orderEvents.orderId, orderId), eq(s.orderEvents.reason, 'DELIVERY_PREFERENCES')));

  it('lets the verified customer set preferences before dispatch and writes them to the timeline', async () => {
    const o = await cxOrder(t, { brandId: brand.id, locationId: brand.locationId, status: 'PICKED_UP' });
    const me = await customerOf(t, o);
    const empty = await me.get(`${API}/track/${o.trackingNumber}/preferences`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ enabled: true, canEdit: true, preferences: null });

    const alt = cxPhone();
    const res = await me.put(`${API}/track/${o.trackingNumber}/preferences`).send({
      leaveWith: 'DOORMAN', leaveWithName: '  Am   Sayed ', callBeforeArrival: true, timeWindow: 'EVENING', altPhone: local(alt), landmark: 'Next to Seoudi market',
    });
    expect(res.status).toBe(200);
    expect(res.body.preferences).toMatchObject({ leaveWith: 'DOORMAN', leaveWithName: 'Am Sayed', callBeforeArrival: true, doNotRingBell: false, timeWindow: 'EVENING', altPhone: alt, landmark: 'Next to Seoudi market' });
    expect(res.body.summary).toContain('leave with the doorman (Am Sayed)');
    expect(res.body.source).toBe('TRACKING');

    const events = await prefsEvents(o.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actorType: 'CUSTOMER', isPublic: true });
    expect(events[0].note).toContain('call before arriving');
    const tracking = await me.get(`${API}/track/${o.trackingNumber}`);
    expect(JSON.stringify(tracking.body)).toContain('Am Sayed');

    // Saving the same values again adds nothing to the timeline.
    await me.put(`${API}/track/${o.trackingNumber}/preferences`).send({ leaveWith: 'DOORMAN', leaveWithName: 'Am Sayed', callBeforeArrival: true, timeWindow: 'EVENING', altPhone: local(alt), landmark: 'Next to Seoudi market' });
    expect(await prefsEvents(o.id)).toHaveLength(1);

    const audit = await t.db.select().from(s.auditLogs).where(and(eq(s.auditLogs.action, 'order.delivery_preferences'), eq(s.auditLogs.entityId, o.id)));
    expect(audit).toHaveLength(1);
  });

  it('validates the choices', async () => {
    const o = await cxOrder(t, { brandId: brand.id, status: 'CREATED' });
    const me = await customerOf(t, o);
    const put = (body: Record<string, unknown>) => me.put(`${API}/track/${o.trackingNumber}/preferences`).send(body);
    expect((await put({ leaveWith: 'DOORMAN' })).body.code).toBe('LEAVE_WITH_NAME_REQUIRED');
    expect((await put({ leaveWith: 'NEIGHBOUR', leaveWithName: 'x' })).body.code).toBe('LEAVE_WITH_NAME_REQUIRED');
    expect((await put({ altPhone: '0123' })).body.code).toBe('INVALID_PHONE');
    expect((await put({ altPhone: local(o.recipientPhone) })).body.code).toBe('ALT_PHONE_SAME');
    expect((await put({ timeWindow: 'MIDNIGHT' })).status).toBe(400);
    expect((await put({ leaveWith: 'ROOF' })).status).toBe(400);
    expect((await put({ landmark: 'x'.repeat(201) })).status).toBe(400);
    expect((await put({ hackerField: true })).status).toBe(400);
    expect(await prefsEvents(o.id)).toHaveLength(0);
  });

  it('is locked once the parcel is out for delivery', async () => {
    const o = await cxOrder(t, { brandId: brand.id, locationId: brand.locationId, status: 'PICKED_UP' });
    await assignTo(t, o.id, hero, true);
    const me = await customerOf(t, o);
    const view = await me.get(`${API}/track/${o.trackingNumber}/preferences`);
    expect(view.body).toMatchObject({ canEdit: false, lockedReason: 'OUT_FOR_DELIVERY' });
    const res = await me.put(`${API}/track/${o.trackingNumber}/preferences`).send({ doNotRingBell: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PREFERENCES_LOCKED');
  });

  it('only the shipment owner can read or change it', async () => {
    const o = await cxOrder(t, { brandId: brand.id, status: 'CREATED' });
    const stranger = await customerOf(t, { recipientPhone: cxPhone(), trackingNumber: o.trackingNumber });
    expect((await stranger.get(`${API}/track/${o.trackingNumber}/preferences`)).status).toBe(404);
    expect((await stranger.put(`${API}/track/${o.trackingNumber}/preferences`).send({ doNotRingBell: true })).status).toBe(404);
    expect((await t.http().get(`${API}/track/${o.trackingNumber}/preferences`)).status).toBe(401);
    expect((await brand.owner.put(`${API}/track/${o.trackingNumber}/preferences`).send({ doNotRingBell: true })).status).toBe(403);
  });

  it('shows preferences to Ops, the owning brand and the hero holding the order — nobody else', async () => {
    const o = await cxOrder(t, { brandId: brand.id, locationId: brand.locationId, status: 'PICKED_UP' });
    const me = await customerOf(t, o);
    await me.put(`${API}/track/${o.trackingNumber}/preferences`).send({ doNotRingBell: true, safePlaceNote: 'Behind the green door' });

    const ops = await t.as('ops');
    const forOps = await ops.get(`${API}/orders/${o.id}/delivery-preferences`);
    expect(forOps.status).toBe(200);
    expect(forOps.body.preferences).toMatchObject({ doNotRingBell: true, safePlaceNote: 'Behind the green door' });
    expect((await brand.owner.get(`${API}/orders/${o.id}/delivery-preferences`)).body.preferences.doNotRingBell).toBe(true);
    expect((await other.owner.get(`${API}/orders/${o.id}/delivery-preferences`)).status).toBe(404);

    expect((await hero.agent.get(`${API}/hero/orders/${o.id}/delivery-preferences`)).status).toBe(404); // not assigned yet
    await assignTo(t, o.id, hero);
    const forHero = await hero.agent.get(`${API}/hero/orders/${o.id}/delivery-preferences`);
    expect(forHero.status).toBe(200);
    expect(forHero.body.preferences).toMatchObject({ doNotRingBell: true, safePlaceNote: 'Behind the green door' });
    const otherHero = await moneyHero(t);
    expect((await otherHero.agent.get(`${API}/hero/orders/${o.id}/delivery-preferences`)).status).toBe(404);
  });

  it('lets Ops record preferences given by phone, and brands cannot', async () => {
    const o = await cxOrder(t, { brandId: brand.id, status: 'CREATED' });
    const ops = await t.as('support');
    const res = await ops.put(`${API}/orders/${o.id}/delivery-preferences`).send({ callBeforeArrival: true, timeWindow: 'MORNING' });
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('STAFF');
    const [ev] = await prefsEvents(o.id);
    expect(ev).toMatchObject({ actorType: 'STAFF', isPublic: false });
    expect(ev.note).toContain('(for the customer)');
    expect((await brand.owner.put(`${API}/orders/${o.id}/delivery-preferences`).send({ callBeforeArrival: true })).status).toBe(403);
  });

  it('remembers a customer’s choices for the next order (place-bound ones only in the same zone)', async () => {
    const phone = cxPhone();
    const first = await cxOrder(t, { brandId: brand.id, status: 'CREATED', phone });
    const me = await customerOf(t, first);
    await me.put(`${API}/track/${first.trackingNumber}/preferences`).send({ leaveWith: 'NEIGHBOUR', leaveWithName: 'Om Ali', callBeforeArrival: true });

    // A new order for the same customer (same zone) gets them automatically.
    const created = await brand.owner.post(`${API}/orders`).send(orderBody({ recipient: { name: 'Salma Adel', phone: local(phone) }, codAmountCents: 0 }));
    expect(created.status).toBe(201);
    const next = created.body;
    const saved = await waitFor(async () => (await t.db.select().from(s.orderDeliveryPreferences).where(eq(s.orderDeliveryPreferences.orderId, next.id)))[0]);
    expect(saved).toMatchObject({ source: 'REMEMBERED', callBeforeArrival: true });
    const ev = await waitFor(async () => (await prefsEvents(next.id))[0]);
    expect(ev.note).toContain('Remembered');

    // The tracking page of an order without saved choices offers the remembered ones.
    const third = await cxOrder(t, { brandId: brand.id, status: 'CREATED', phone });
    const view = await (await customerOf(t, third)).get(`${API}/track/${third.trackingNumber}/preferences`);
    expect(view.body.preferences).toBeNull();
    expect(view.body.remembered).toMatchObject({ callBeforeArrival: true });
  });

  it('respects the network switch', async () => {
    const settings = t.app.get(SettingsService);
    await settings.set('customer', { preferencesEnabled: false }, null);
    try {
      const o = await cxOrder(t, { brandId: brand.id, status: 'CREATED' });
      const res = await (await customerOf(t, o)).put(`${API}/track/${o.trackingNumber}/preferences`).send({ doNotRingBell: true });
      expect(res.body.code).toBe('PREFERENCES_DISABLED');
    } finally {
      await settings.set('customer', { preferencesEnabled: true }, null);
    }
  });
});
