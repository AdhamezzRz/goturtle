import { and, eq, like } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import * as s from '../src/db/schema';
import { OtpService } from '../src/core/otp.service';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { API, assertBalanced, moneyBrand, moneyHero, outForDelivery, reloadOrder } from './money-factories';

const NEAR = { lat: 30.0601, lng: 31.3428 };
const HOUR = 3_600_000;

/**
 * Offline-first hero actions: the outbox of the hero app replays deliver / fail
 * with a clientActionId (idempotency key) and the time the action really happened.
 */
describe('Hero offline actions — idempotent replay & occurredAt (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof moneyBrand>>;
  let hero: Awaited<ReturnType<typeof moneyHero>>;
  let otherHero: Awaited<ReturnType<typeof moneyHero>>;

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await moneyBrand(t);
    hero = await moneyHero(t);
    otherHero = await moneyHero(t);
  });
  afterAll(() => t.close());

  const deliver = (orderId: string, body: Record<string, unknown>, who = hero) => who.agent.post(`${API}/hero/tasks/orders/${orderId}/deliver`).send(body);
  const fail = (orderId: string, body: Record<string, unknown>) => hero.agent.post(`${API}/hero/tasks/orders/${orderId}/fail`).send(body);
  const events = (orderId: string, status: (typeof s.orderEvents.$inferSelect)['status']) =>
    t.db.select().from(s.orderEvents).where(and(eq(s.orderEvents.orderId, orderId), eq(s.orderEvents.status, status)));
  const postings = (orderId: string) => t.db.select().from(s.ledgerTransactions).where(like(s.ledgerTransactions.reference, `order:${orderId}:%`));
  const attempts = (orderId: string) => t.db.select().from(s.deliveryAttempts).where(eq(s.deliveryAttempts.orderId, orderId));
  const clientAction = async (id: string) => (await t.db.select().from(s.heroClientActions).where(eq(s.heroClientActions.clientActionId, id)).limit(1))[0];
  /** Pretend the parcel went out a while ago (so an offline time earlier than now is plausible). */
  const wentOutAgo = (orderId: string, ms: number) => t.db.update(s.orders).set({ outForDeliveryAt: new Date(Date.now() - ms) }).where(eq(s.orders.id, orderId));

  it('replaying a delivery returns the same result and applies it once (one posting set, one event, custody once)', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 45_000, hero });
    const key = randomUUID();
    const custody0 = (await hero.reload()).cashOnHandCents;

    const first = await deliver(o.id, { collectedCents: 45_000, clientActionId: key, ...NEAR });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ id: o.id, status: 'DELIVERED', replayed: false });
    const postings0 = (await postings(o.id)).map((p) => p.reference).sort();
    expect(postings0.length).toBeGreaterThan(0);

    const again = await deliver(o.id, { collectedCents: 45_000, clientActionId: key, ...NEAR });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ id: o.id, status: 'DELIVERED', replayed: true });
    const { replayed: _a, ...firstStop } = first.body;
    const { replayed: _b, ...againStop } = again.body;
    expect(againStop).toEqual(firstStop);

    expect((await postings(o.id)).map((p) => p.reference).sort()).toEqual(postings0);
    expect(await events(o.id, 'DELIVERED')).toHaveLength(1);
    expect(await attempts(o.id)).toHaveLength(1);
    expect((await hero.reload()).cashOnHandCents).toBe(custody0 + 45_000);
    expect(await clientAction(key)).toMatchObject({ courierId: hero.id, orderId: o.id, action: 'deliver', state: 'APPLIED', resultStatus: 'DELIVERED' });

    // Without a key the old behaviour stands: a second delivery is an invalid transition.
    const dup = await deliver(o.id, { collectedCents: 45_000 });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('INVALID_TRANSITION');
    expect(dup.body.replayed).toBeUndefined();
    await assertBalanced(t);
  });

  it('concurrent duplicates (flaky 4G resend) still deliver exactly once', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 30_000, hero });
    const key = randomUUID();
    const res = await Promise.all([1, 2, 3].map(() => deliver(o.id, { collectedCents: 30_000, clientActionId: key })));
    const ok = res.filter((r) => r.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of res) {
      if (r.status === 200) expect(r.body.status).toBe('DELIVERED');
      else expect([r.status, r.body.code]).toEqual([409, 'CLIENT_ACTION_IN_PROGRESS']);
    }
    expect(ok.filter((r) => r.body.replayed === false)).toHaveLength(1);
    expect(await events(o.id, 'DELIVERED')).toHaveLength(1);
    expect((await t.db.select().from(s.ledgerTransactions).where(eq(s.ledgerTransactions.reference, `order:${o.id}:cod`)))).toHaveLength(1);
    // The client retries the 409 later and gets the result.
    expect((await deliver(o.id, { collectedCents: 30_000, clientActionId: key })).body).toMatchObject({ status: 'DELIVERED', replayed: true });
    await assertBalanced(t);
  });

  it('a key belongs to one action: reusing it for another parcel is refused', async () => {
    const a = await outForDelivery(t, { brandId: brand.id, codCents: 10_000, hero });
    const b = await outForDelivery(t, { brandId: brand.id, codCents: 10_000, hero });
    const key = randomUUID();
    expect((await deliver(a.id, { collectedCents: 10_000, clientActionId: key })).status).toBe(200);
    const res = await deliver(b.id, { collectedCents: 10_000, clientActionId: key });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CLIENT_ACTION_CONFLICT');
    expect((await reloadOrder(t, b.id)).status).toBe('OUT_FOR_DELIVERY');
    // Keys are per hero: another hero's identical key does not collide (and cannot touch this parcel).
    const other = await deliver(b.id, { collectedCents: 10_000, clientActionId: key }, otherHero);
    expect(other.status).toBe(404);
  });

  it('validates the key format', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 0, hero });
    for (const bad of ['short', 'x'.repeat(65), 'has space here', '../../etc']) {
      const res = await deliver(o.id, { collectedCents: 0, clientActionId: bad });
      expect(res.status).toBe(400);
    }
    expect((await deliver(o.id, { collectedCents: 0, occurredAt: 'yesterday' })).status).toBe(400);
  });

  it('a refused delivery (wrong OTP) releases the key so the corrected resend goes through — and the replay does not re-check the code', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 20_000, hero });
    await t.db.update(s.orders).set({ deliveryOtpRequired: true }).where(eq(s.orders.id, o.id));
    const { code } = await t.app.get(OtpService).issue(o.recipientPhone, 'DELIVERY', { orderId: o.id, send: false });
    const wrong = code === '0000' ? '1111' : '0000';
    const key = randomUUID();
    const occurredAt = new Date(Date.now() - 60_000).toISOString();

    const bad = await deliver(o.id, { collectedCents: 20_000, otp: wrong, clientActionId: key, occurredAt });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('OTP_INVALID');
    expect(await clientAction(key)).toBeUndefined();

    const good = await deliver(o.id, { collectedCents: 20_000, otp: code, clientActionId: key, occurredAt });
    expect(good.status).toBe(200);
    expect(good.body).toMatchObject({ status: 'DELIVERED', replayed: false });
    // The code is consumed now; the replay must not need it again.
    const replay = await deliver(o.id, { collectedCents: 20_000, otp: code, clientActionId: key, occurredAt });
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    const [ev] = await events(o.id, 'DELIVERED');
    expect(ev.metadata).toMatchObject({ otpVerified: true, offline: true, clientActionId: key });
  });

  it('honours occurredAt for an offline delivery and keeps the receive time in the event', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 15_000, hero });
    await wentOutAgo(o.id, 3 * HOUR);
    const occurredAt = new Date(Date.now() - 2 * HOUR);
    const before = Date.now();
    const res = await deliver(o.id, { collectedCents: 15_000, clientActionId: randomUUID(), occurredAt: occurredAt.toISOString(), ...NEAR });
    expect(res.status).toBe(200);
    const row = await reloadOrder(t, o.id);
    expect(row.deliveredAt!.getTime()).toBe(occurredAt.getTime());
    const [ev] = await events(o.id, 'DELIVERED');
    expect(ev.createdAt.getTime()).toBe(occurredAt.getTime());
    const meta = ev.metadata as { offline: boolean; occurredAt: string; receivedAt: string };
    expect(meta.offline).toBe(true);
    expect(meta.occurredAt).toBe(occurredAt.toISOString());
    expect(Date.parse(meta.receivedAt)).toBeGreaterThanOrEqual(before - 1000);
    const [attempt] = await attempts(o.id);
    expect(attempt.createdAt.getTime()).toBe(occurredAt.getTime());
    await assertBalanced(t);
  });

  it('never dates a delivery before the parcel went out (phone clock skew)', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 0, hero });
    const out = (await reloadOrder(t, o.id)).outForDeliveryAt!;
    const res = await deliver(o.id, { collectedCents: 0, occurredAt: new Date(out.getTime() - 20 * 60_000).toISOString() });
    expect(res.status).toBe(200);
    expect((await reloadOrder(t, o.id)).deliveredAt!.getTime()).toBe(out.getTime());
  });

  it('rejects an occurredAt older than 24 h or more than 2 min ahead, changing nothing', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 12_000, hero });
    const key = randomUUID();
    const old = await deliver(o.id, { collectedCents: 12_000, clientActionId: key, occurredAt: new Date(Date.now() - 25 * HOUR).toISOString() });
    expect(old.status).toBe(422);
    expect(old.body.code).toBe('OCCURRED_AT_OUT_OF_RANGE');
    expect(old.body.details).toMatchObject({ reason: 'TOO_OLD', maxAgeHours: 24 });
    const ahead = await deliver(o.id, { collectedCents: 12_000, clientActionId: key, occurredAt: new Date(Date.now() + 5 * 60_000).toISOString() });
    expect(ahead.status).toBe(422);
    expect(ahead.body.details.reason).toBe('IN_FUTURE');
    expect((await reloadOrder(t, o.id)).status).toBe('OUT_FOR_DELIVERY');
    expect(await events(o.id, 'DELIVERED')).toHaveLength(0);
    // A small skew ahead is fine (and the key is free again).
    const ok = await deliver(o.id, { collectedCents: 12_000, clientActionId: key, occurredAt: new Date(Date.now() + 60_000).toISOString() });
    expect(ok.status).toBe(200);
  });

  it('a failed attempt replays once, is dated when it happened and still obeys the GPS and call rules', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 25_000, hero });
    await wentOutAgo(o.id, 3 * HOUR);
    const occurredAt = new Date(Date.now() - 30 * 60_000);
    const key = randomUUID();
    const body = { reason: 'CUSTOMER_UNREACHABLE', clientActionId: key, occurredAt: occurredAt.toISOString() };

    // Unlike a backfill, an offline replay keeps every integrity rule: no position → refused.
    const noGps = await fail(o.id, body);
    expect(noGps.status).toBe(422);
    expect(noGps.body.code).toBe('LOCATION_REQUIRED');

    // Calls count only when made before the attempt: one logged after it does not help.
    const after = new Date(Date.now() - 10 * 60_000);
    await t.db.insert(s.callLogs).values({ orderId: o.id, courierId: hero.id, provider: 'direct', status: 'NO_ANSWER', startedAt: after, endedAt: after, createdAt: after });
    const noCall = await fail(o.id, { ...body, ...NEAR });
    expect(noCall.status).toBe(422);
    expect(noCall.body.code).toBe('CALLS_REQUIRED');

    // Two calls, spaced, before the attempt (the rule asks for 2 for an unreachable customer).
    for (const min of [20, 8]) {
      const at = new Date(occurredAt.getTime() - min * 60_000);
      await t.db.insert(s.callLogs).values({ orderId: o.id, courierId: hero.id, provider: 'direct', status: 'NO_ANSWER', startedAt: at, endedAt: at, createdAt: at });
    }
    const res = await fail(o.id, { ...body, ...NEAR });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'FAILED_ATTEMPT', attempts: 1, replayed: false });

    const again = await fail(o.id, { ...body, ...NEAR });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: 'FAILED_ATTEMPT', attempts: 1, replayed: true });

    const evs = await events(o.id, 'FAILED_ATTEMPT');
    expect(evs).toHaveLength(1);
    expect(evs[0].createdAt.getTime()).toBe(occurredAt.getTime());
    expect(evs[0].metadata).toMatchObject({ offline: true, clientActionId: key });
    const tries = await attempts(o.id);
    expect(tries).toHaveLength(1);
    expect(tries[0]).toMatchObject({ success: false, failureReason: 'CUSTOMER_UNREACHABLE', callCount: 2 });
    expect(tries[0].createdAt.getTime()).toBe(occurredAt.getTime());
    expect((await reloadOrder(t, o.id)).attempts).toBe(1);
    await assertBalanced(t);
  });

  it('return actions accept the same key (replay-safe hand back to the brand)', async () => {
    const o = await outForDelivery(t, { brandId: brand.id, codCents: 0, hero });
    await t.db.insert(s.callLogs).values({ orderId: o.id, courierId: hero.id, provider: 'direct', status: 'NO_ANSWER', startedAt: new Date(Date.now() - 60_000) });
    expect((await fail(o.id, { reason: 'CUSTOMER_REFUSED', ...NEAR })).body.status).toBe('RETURN_PENDING');
    const out = await hero.agent.post(`${API}/hero/tasks/orders/${o.id}/return-out`).send({ clientActionId: randomUUID() });
    expect(out.body.status).toBe('RETURN_OUT');
    const key = randomUUID();
    const r1 = await hero.agent.post(`${API}/hero/tasks/orders/${o.id}/returned`).send({ clientActionId: key, receivedBy: 'Store manager' });
    const r2 = await hero.agent.post(`${API}/hero/tasks/orders/${o.id}/returned`).send({ clientActionId: key, receivedBy: 'Store manager' });
    expect([r1.status, r1.body.status, r1.body.replayed]).toEqual([200, 'RETURNED', false]);
    expect([r2.status, r2.body.status, r2.body.replayed]).toEqual([200, 'RETURNED', true]);
    expect(await events(o.id, 'RETURNED')).toHaveLength(1);
    expect((await postings(o.id)).filter((p) => p.reference.includes('return'))).toHaveLength(1);
    await assertBalanced(t);
  });
});
