import { and, eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { OrderWorkflowService } from '../src/modules/orders/order-workflow.service';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { STAFF_ACTOR, assertBalanced, moneyHero, postingOf, wallet } from './money-factories';
import { API, customerOf, cxBrand, cxOrder, reload, type CxOrder } from './customer-factories';

const DAY = 86_400_000;

describe('Customer experience — self-service returns and exchanges (e2e)', () => {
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

  const delivered = (b = brand, daysAgo = 2) => cxOrder(t, { brandId: b.id, locationId: b.locationId, status: 'DELIVERED', codCents: 45_000, deliveredAt: new Date(Date.now() - daysAgo * DAY) });
  const ask = async (o: CxOrder, body: Record<string, unknown>) => (await customerOf(t, o)).post(`${API}/track/${o.trackingNumber}/returns`).send(body);
  const requestOf = async (orderId: string) => (await t.db.select().from(s.returnRequests).where(eq(s.returnRequests.orderId, orderId)))[0];

  /** Drives the reverse order to DELIVERED through the real workflow, the hero handing over what was collected. */
  async function completeLeg(legId: string) {
    const wf = t.app.get(OrderWorkflowService);
    const leg = await reload(t, legId);
    await wf.transition(legId, 'PICKED_UP', STAFF_ACTOR, { courierId: hero.id });
    await wf.transition(legId, 'RECEIVED_AT_HUB', STAFF_ACTOR, { hubId: hero.hubId });
    await wf.transition(legId, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id });
    await wf.transition(legId, 'OUT_FOR_DELIVERY', STAFF_ACTOR, { courierId: hero.id });
    return wf.transition(legId, 'DELIVERED', STAFF_ACTOR, { courierId: hero.id, delivery: { collectedCents: leg.collectCents } });
  }

  describe('customer side', () => {
    it('shows the window, reasons and fee for a delivered order', async () => {
      const o = await delivered();
      const res = await (await customerOf(t, o)).get(`${API}/track/${o.trackingNumber}/returns`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ enabled: true, eligible: true, reason: null, policy: { windowDays: 14, feePayer: 'CUSTOMER', exchangeAllowed: true } });
      expect(res.body.policy.reasons).toContain('DAMAGED');
      expect(res.body.fee.returnCents).toBeGreaterThan(0);
      expect(new Date(res.body.deadline).getTime()).toBeCloseTo(o.deliveredAt!.getTime() + 14 * DAY, -3);
    });

    it('refuses orders that are not delivered or are past the window', async () => {
      const moving = await cxOrder(t, { brandId: brand.id, status: 'RECEIVED_AT_HUB' });
      expect((await (await customerOf(t, moving)).get(`${API}/track/${moving.trackingNumber}/returns`)).body).toMatchObject({ eligible: false, reason: 'NOT_DELIVERED' });
      const res = await ask(moving, { type: 'RETURN', reason: 'DAMAGED' });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('NOT_DELIVERED');

      const old = await delivered(brand, 20);
      expect((await ask(old, { type: 'RETURN', reason: 'DAMAGED' })).body.code).toBe('WINDOW_CLOSED');
    });

    it('validates the request', async () => {
      const o = await delivered();
      expect((await ask(o, { type: 'REFUND', reason: 'DAMAGED' })).status).toBe(400);
      expect((await ask(o, { type: 'RETURN', reason: 'BORED' })).status).toBe(400);
      expect((await ask(o, { type: 'RETURN', reason: 'DAMAGED', photos: ['javascript:alert(1)'] })).status).toBe(400);
      expect((await ask(o, { type: 'RETURN', reason: 'DAMAGED', photos: Array(5).fill('/api/v1/files/a.jpg') })).status).toBe(400);
      expect((await ask(o, { type: 'RETURN', reason: 'DAMAGED', note: 'x'.repeat(1001) })).status).toBe(400);
      expect(await requestOf(o.id)).toBeUndefined();
    });

    it('creates one request, tells the brand, and lets the customer withdraw it', async () => {
      const o = await delivered();
      const res = await ask(o, { type: 'RETURN', reason: 'DAMAGED', note: 'The zip is broken', photos: ['/api/v1/files/zip.jpg'] });
      expect(res.status).toBe(201);
      expect(res.body.eligible).toBe(false);
      expect(res.body.reason).toBe('ALREADY_REQUESTED');
      const [req] = res.body.requests;
      expect(req).toMatchObject({ type: 'RETURN', reason: 'DAMAGED', status: 'REQUESTED', feePayer: 'CUSTOMER', photos: ['/api/v1/files/zip.jpg'] });
      expect(req.code).toMatch(/^RR-\d+/);
      expect(req.feeCents).toBeGreaterThan(0);

      expect((await ask(o, { type: 'RETURN', reason: 'DAMAGED' })).body.code).toBe('ALREADY_REQUESTED');
      const [ev] = await t.db.select().from(s.orderEvents).where(and(eq(s.orderEvents.orderId, o.id), eq(s.orderEvents.reason, 'RETURN_REQUESTED')));
      expect(ev).toMatchObject({ actorType: 'CUSTOMER', isPublic: true });
      const inbox = await t.db.select().from(s.notifications).where(and(eq(s.notifications.template, 'return_requested'), eq(s.notifications.orderId, o.id)));
      expect(inbox.length).toBeGreaterThanOrEqual(1);

      const me = await customerOf(t, o);
      const cancelled = await me.post(`${API}/track/${o.trackingNumber}/returns/${req.id}/cancel`);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.requests[0].status).toBe('CANCELLED');
      expect(cancelled.body.eligible).toBe(true);
      expect((await me.post(`${API}/track/${o.trackingNumber}/returns/${req.id}/cancel`)).body.code).toBe('RETURN_NOT_PENDING');
    });

    it('hides other people’s orders', async () => {
      const o = await delivered();
      const stranger = await customerOf(t, { recipientPhone: '+201099999999', trackingNumber: o.trackingNumber });
      expect((await stranger.get(`${API}/track/${o.trackingNumber}/returns`)).status).toBe(404);
      expect((await stranger.post(`${API}/track/${o.trackingNumber}/returns`).send({ type: 'RETURN', reason: 'DAMAGED' })).status).toBe(404);
    });
  });

  describe('brand policy', () => {
    it('lets a brand set its own window, reasons, payer and exchanges, and applies them', async () => {
      const b = await cxBrand(t);
      const initial = await b.owner.get(`${API}/returns/policy`);
      expect(initial.body.policy).toMatchObject({ customised: false, windowDays: 14 });
      const set = await b.owner.put(`${API}/returns/policy`).send({ windowDays: 3, allowedReasons: ['DAMAGED', 'WRONG_ITEM'], feePayer: 'BRAND', exchangeAllowed: false });
      expect(set.status).toBe(200);
      expect(set.body.policy).toMatchObject({ customised: true, enabled: true, windowDays: 3, allowedReasons: ['DAMAGED', 'WRONG_ITEM'], feePayer: 'BRAND', exchangeAllowed: false });
      expect((await b.owner.put(`${API}/returns/policy`).send({ windowDays: 0 })).status).toBe(400);
      expect((await b.owner.put(`${API}/returns/policy`).send({ allowedReasons: [] })).status).toBe(400);

      const o = await delivered(b, 1);
      const view = await (await customerOf(t, o)).get(`${API}/track/${o.trackingNumber}/returns`);
      expect(view.body.fee).toEqual({ returnCents: 0, exchangeCents: 0 });
      expect((await ask(o, { type: 'RETURN', reason: 'CHANGED_MIND' })).body.code).toBe('REASON_NOT_ALLOWED');
      expect((await ask(o, { type: 'EXCHANGE', reason: 'DAMAGED' })).body.code).toBe('EXCHANGE_NOT_ALLOWED');
      expect((await ask(await delivered(b, 4), { type: 'RETURN', reason: 'DAMAGED' })).body.code).toBe('WINDOW_CLOSED');

      await b.owner.put(`${API}/returns/policy`).send({ enabled: false });
      const off = await ask(o, { type: 'RETURN', reason: 'DAMAGED' });
      expect(off.status).toBe(403);
      expect(off.body.code).toBe('RETURNS_DISABLED');
    });

    it('needs a brand for staff and is scoped for brands', async () => {
      const ops = await t.as('ops');
      expect((await ops.get(`${API}/returns/policy`)).body.code).toBe('BRAND_REQUIRED');
      expect((await ops.get(`${API}/returns/policy`).query({ brandId: brand.id })).status).toBe(200);
      // A brand cannot reach another brand's policy by passing its id.
      const mine = await other.owner.put(`${API}/returns/policy`).send({ windowDays: 7, brandId: brand.id });
      expect(mine.body.brandId).toBe(other.id);
      expect((await ops.get(`${API}/returns/policy`).query({ brandId: brand.id })).body.policy.windowDays).toBe(14);
      expect((await (await t.as('hero1')).get(`${API}/returns/policy`)).status).toBe(403);
    });
  });

  describe('decisions', () => {
    it('approval creates the pickup order priced with the rate card; its delivery completes the request and posts the fee', async () => {
      const o = await delivered();
      await ask(o, { type: 'RETURN', reason: 'SIZE_FIT' });
      const req = await requestOf(o.id);

      expect((await other.owner.post(`${API}/returns/${req.id}/approve`).send({})).status).toBe(404);
      const res = await brand.owner.post(`${API}/returns/${req.id}/approve`).send({ note: 'Keep the original box' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'APPROVED', decisionNote: 'Keep the original box', autoApproved: false });
      expect(res.body.returnOrder.type).toBe('RETURN');
      expect((await brand.owner.post(`${API}/returns/${req.id}/approve`).send({})).body.code).toBe('RETURN_NOT_PENDING');

      const leg = await reload(t, res.body.returnOrderId);
      expect(leg).toMatchObject({ type: 'RETURN', status: 'CREATED', brandId: brand.id, parentOrderId: o.id, pickupLocationId: brand.locationId, feesPaidBy: 'RECIPIENT' });
      expect(leg.totalFeesCents).toBe(req.feeCents);
      expect(leg.collectCents).toBe(req.feeCents);
      expect(leg.notes).toContain(o.recipientPhone);
      expect(leg.metadata).toMatchObject({ returnRequestId: req.id, collectedFrom: { phone: o.recipientPhone } });
      const told = await t.db.select().from(s.notifications).where(and(eq(s.notifications.template, 'return_approved'), eq(s.notifications.orderId, o.id)));
      expect(told).toHaveLength(1);
      expect(told[0].body).toContain(leg.trackingNumber);

      const before = await wallet(t, brand.id);
      await completeLeg(leg.id);
      expect((await requestOf(o.id)).status).toBe('COMPLETED');
      const fees = await postingOf(t, `order:${leg.id}:fees`);
      expect(fees).toBeTruthy();
      // The customer paid the fee to the hero: the brand's wallet is unchanged, the hero holds the cash.
      expect(await wallet(t, brand.id)).toBe(before);
      await assertBalanced(t);
    });

    it('a brand-paid return charges the brand wallet when the parcel is back', async () => {
      const b = await cxBrand(t);
      await b.owner.put(`${API}/returns/policy`).send({ feePayer: 'BRAND' });
      const o = await delivered(b);
      await ask(o, { type: 'RETURN', reason: 'DAMAGED' });
      const req = await requestOf(o.id);
      const res = await b.owner.post(`${API}/returns/${req.id}/approve`).send({});
      const leg = await reload(t, res.body.returnOrderId);
      expect(leg).toMatchObject({ feesPaidBy: 'BRAND', collectCents: 0 });
      const before = await wallet(t, b.id);
      await completeLeg(leg.id);
      expect(before - (await wallet(t, b.id))).toBe(leg.totalFeesCents);
      await assertBalanced(t);
    });

    it('rejection needs a reason the customer sees', async () => {
      const o = await delivered();
      await ask(o, { type: 'RETURN', reason: 'CHANGED_MIND' });
      const req = await requestOf(o.id);
      expect((await brand.owner.post(`${API}/returns/${req.id}/reject`).send({})).status).toBe(400);
      expect((await other.owner.post(`${API}/returns/${req.id}/reject`).send({ note: 'Not allowed' })).status).toBe(404);
      const res = await brand.owner.post(`${API}/returns/${req.id}/reject`).send({ note: 'Opened hygiene products cannot be returned' });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ status: 'REJECTED', decisionNote: 'Opened hygiene products cannot be returned', returnOrderId: null });
      const view = await (await customerOf(t, o)).get(`${API}/track/${o.trackingNumber}/returns`);
      expect(view.body.requests[0]).toMatchObject({ status: 'REJECTED', decisionNote: 'Opened hygiene products cannot be returned' });
      const told = await t.db.select().from(s.notifications).where(and(eq(s.notifications.template, 'return_rejected'), eq(s.notifications.orderId, o.id)));
      expect(told).toHaveLength(1);
      expect((await brand.owner.post(`${API}/returns/${req.id}/approve`).send({})).body.code).toBe('RETURN_NOT_PENDING');
    });

    it('auto-approves when the brand chose to', async () => {
      const b = await cxBrand(t);
      await b.owner.put(`${API}/returns/policy`).send({ autoApprove: true });
      const o = await delivered(b);
      const res = await ask(o, { type: 'RETURN', reason: 'WRONG_ITEM' });
      expect(res.status).toBe(201);
      expect(res.body.requests[0].status).toBe('APPROVED');
      expect(res.body.requests[0].returnOrder.trackingNumber).toBeTruthy();
      expect((await requestOf(o.id)).autoApproved).toBe(true);
    });

    it('an approved exchange sends a replacement that collects the old item', async () => {
      const o = await delivered();
      await ask(o, { type: 'EXCHANGE', reason: 'SIZE_FIT', note: 'Need L instead of M' });
      const req = await requestOf(o.id);
      const res = await brand.owner.post(`${API}/returns/${req.id}/approve`).send({});
      expect(res.status).toBe(200);
      const replacement = await reload(t, res.body.returnOrderId);
      expect(replacement).toMatchObject({ type: 'EXCHANGE', status: 'CREATED', parentOrderId: o.id, recipientPhone: o.recipientPhone, paymentMethod: 'PREPAID', codAmountCents: 0, feesPaidBy: 'RECIPIENT' });
      expect(replacement.collectCents).toBe(replacement.totalFeesCents);
      expect(replacement.notes).toContain(req.code);
    });
  });

  describe('lists', () => {
    it('brands see only their requests; Ops sees every brand and can filter', async () => {
      const mine = await delivered(other);
      await ask(mine, { type: 'RETURN', reason: 'DAMAGED' });

      const list = await brand.owner.get(`${API}/returns`).query({ pageSize: 100 });
      expect(list.status).toBe(200);
      expect(list.body.data.every((r: { brandId: string }) => r.brandId === brand.id)).toBe(true);
      expect(list.body.counts.REQUESTED + list.body.counts.APPROVED + list.body.counts.COMPLETED).toBeGreaterThan(0);
      const otherReq = await requestOf(mine.id);
      expect((await brand.owner.get(`${API}/returns/${otherReq.id}`)).status).toBe(404);
      expect((await brand.owner.get(`${API}/returns`).query({ brandId: other.id })).body.data.some((r: { brandId: string }) => r.brandId === other.id)).toBe(false);

      const ops = await t.as('ops');
      const all = await ops.get(`${API}/returns`).query({ pageSize: 100 });
      const brands = new Set(all.body.data.map((r: { brandId: string }) => r.brandId));
      expect(brands.has(brand.id) && brands.has(other.id)).toBe(true);
      const filtered = await ops.get(`${API}/returns`).query({ brandId: other.id, status: 'REQUESTED' });
      expect(filtered.body.data.map((r: { id: string }) => r.id)).toContain(otherReq.id);
      const byTn = await ops.get(`${API}/returns`).query({ q: mine.trackingNumber });
      expect(byTn.body.data).toHaveLength(1);
      expect((await ops.get(`${API}/returns/${otherReq.id}`)).body.order.trackingNumber).toBe(mine.trackingNumber);
      expect((await ops.get(`${API}/returns`).query({ status: 'LOST' })).status).toBe(400);
      expect((await (await t.as('hero1')).get(`${API}/returns`)).status).toBe(403);
    });
  });
});
