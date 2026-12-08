import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { ReferralsService } from '../src/modules/growth/referrals.service';
import type { TestContext } from './helpers';
import { bootTestApp, type Agent } from './ops-factories';
import { assertBalanced, balance, insertOrder, notificationsFor } from './money-factories';
import { API, PUB, acceptAllDocuments, setGrowth, submitBrandApplication, submitHeroApplication, visitor } from './growth-factories';

describe('Growth — referrals', () => {
  let t: TestContext;
  let ops: Agent;
  let heroCode: string;
  let brandCode: string;

  beforeAll(async () => {
    t = await bootTestApp();
    // Small targets so a test can qualify a newcomer with a few delivered orders.
    await setGrowth(t, { trainingRequired: false, heroReferralDeliveries: 2, brandReferralOrders: 2, heroReferralBonusCents: 15_000, brandReferralBonusCents: 25_000 });
    ops = await t.as('ops');
    heroCode = (await (await t.as('hero1')).get(`${API}/hero/referrals`)).body.code;
    brandCode = (await (await t.as('brandNile')).get(`${API}/growth/referrals/mine`)).body.code;
  });
  afterAll(async () => {
    await setGrowth(t);
    await t.close();
  });

  const hero1Id = async () =>
    (await t.db.select({ id: s.couriers.id }).from(s.couriers).innerJoin(s.users, eq(s.users.id, s.couriers.userId)).where(eq(s.users.phone, '+201200000001')).limit(1))[0].id;
  const nileId = async () => (await t.db.select().from(s.brands).where(eq(s.brands.code, 'NILE')).limit(1))[0].id;
  const referralOf = async (where: { heroApplicationId?: string; brandApplicationId?: string }) =>
    (await t.db.select().from(s.referrals).where(where.heroApplicationId ? eq(s.referrals.heroApplicationId, where.heroApplicationId) : eq(s.referrals.brandApplicationId, where.brandApplicationId!)).limit(1))[0];

  it('every hero and brand has one stable code with share links; the rules come from Settings', async () => {
    const hero = await t.as('hero1');
    const mine = await hero.get(`${API}/hero/referrals`);
    expect(mine.status).toBe(200);
    expect(mine.body.code).toMatch(/^GT[A-Z2-9]{6}$/);
    expect(mine.body.code).toBe(heroCode);
    expect(mine.body.links.hero).toContain(`/join?ref=${heroCode}`);
    expect(mine.body.links.brand).toContain(`/signup?ref=${heroCode}`);
    expect(mine.body.rules).toMatchObject({ heroBonusCents: 15_000, heroDeliveries: 2, brandBonusCents: 25_000, brandOrders: 2 });
    expect((await hero.get(`${API}/hero/referrals`)).body.code).toBe(heroCode);
    expect(brandCode).not.toBe(heroCode);

    // Each portal sees only its own route.
    expect((await ops.get(`${API}/growth/referrals/mine`)).status).toBe(403);
    expect((await (await t.as('brandNile')).get(`${API}/hero/referrals`)).status).toBe(403);
    expect((await (await t.as('brandNile')).get(`${API}/growth/referrals`)).status).toBe(403);
    expect((await (await t.as('dispatcher')).get(`${API}/growth/referrals`)).status).toBe(403);
  });

  it('the signup forms can check a code (heroes show by first name only)', async () => {
    const ok = await visitor(t).get(`${PUB}/referral/${heroCode.toLowerCase()}`);
    expect(ok.body).toMatchObject({ valid: true, code: heroCode, inviterType: 'COURIER' });
    expect(ok.body.inviterName).not.toContain(' ');
    expect((await visitor(t).get(`${PUB}/referral/${brandCode}`)).body).toMatchObject({ valid: true, inviterType: 'BRAND', inviterName: 'Nile Threads' });
    expect((await visitor(t).get(`${PUB}/referral/GTNOPE99`)).body).toEqual({ valid: false });
    // A wrong code on a form is an error, not silently dropped.
    await expect(submitHeroApplication(t, { referralCode: 'GTNOPE99' })).rejects.toThrow(/INVALID_REFERRAL_CODE/);
  });

  it('hero invites a hero: pending → joined at activation → paid once through payroll after the deliveries', async () => {
    const a = await submitHeroApplication(t, { referralCode: heroCode });
    let r = await referralOf({ heroApplicationId: a.id });
    expect(r).toMatchObject({ status: 'PENDING', code: heroCode, referrerType: 'COURIER', refereeType: 'COURIER' });
    expect((await ops.get(`${API}/growth/hero-applications/${a.id}`)).body.referral).toMatchObject({ code: heroCode, status: 'PENDING' });

    await acceptAllDocuments(ops, 'hero-applications', a.id);
    const act = await ops.post(`${API}/growth/hero-applications/${a.id}/activate`).send({ employmentType: 'FREELANCE' });
    expect(act.status).toBe(200);
    const newHeroId = act.body.courier.id as string;
    r = await referralOf({ heroApplicationId: a.id });
    expect(r).toMatchObject({ status: 'JOINED', refereeCourierId: newHeroId, targetCount: 2 });

    const referrer = await hero1Id();
    const payableBefore = await balance(t, { courierPayable: referrer });
    const nile = await nileId();
    await insertOrder(t, { brandId: nile, status: 'DELIVERED', courierId: newHeroId });
    expect((await ops.post(`${API}/growth/referrals/recheck`).send({})).status).toBe(200);
    r = await referralOf({ heroApplicationId: a.id });
    expect(r).toMatchObject({ status: 'JOINED', progressCount: 1 });

    await insertOrder(t, { brandId: nile, status: 'DELIVERED', courierId: newHeroId });
    const run = await ops.post(`${API}/growth/referrals/recheck`).send({});
    expect(run.body.paid).toBeGreaterThanOrEqual(1);
    r = await referralOf({ heroApplicationId: a.id });
    expect(r).toMatchObject({ status: 'PAID', bonusCents: 15_000, ledgerReference: `adjustment:rf${r.id}` });
    const [adj] = await t.db.select().from(s.courierAdjustments).where(eq(s.courierAdjustments.id, `rf${r.id}`));
    expect(adj).toMatchObject({ courierId: referrer, type: 'BONUS', amountCents: 15_000 });
    expect(Math.abs((await balance(t, { courierPayable: referrer })) - payableBefore)).toBe(15_000);

    // Paying again (the job, a double click) changes nothing.
    expect(await t.app.get(ReferralsService).pay(r.id)).toBe(false);
    await ops.post(`${API}/growth/referrals/recheck`).send({});
    expect(await t.db.select().from(s.courierAdjustments).where(eq(s.courierAdjustments.id, `rf${r.id}`))).toHaveLength(1);
    expect(await t.db.select().from(s.ledgerTransactions).where(eq(s.ledgerTransactions.reference, `adjustment:rf${r.id}`))).toHaveLength(1);
    expect(Math.abs((await balance(t, { courierPayable: referrer })) - payableBefore)).toBe(15_000);
    await assertBalanced(t);

    const heroUser = (await t.login('hero1')).user;
    expect((await notificationsFor(t, heroUser.id, 'referral_bonus')).length).toBeGreaterThanOrEqual(1);
    const mine = await (await t.as('hero1')).get(`${API}/hero/referrals`);
    expect(mine.body.referrals.find((x: any) => x.id === r.id)).toMatchObject({ status: 'PAID', bonusCents: 15_000 });
    expect(mine.body.totals.earnedCents).toBeGreaterThanOrEqual(15_000);
  });

  it('brand invites a brand: joined at approval → paid to the wallet once the new brand has delivered orders', async () => {
    const a = await submitBrandApplication(t, { referralCode: brandCode });
    expect((await referralOf({ brandApplicationId: a.id })).status).toBe('PENDING');
    await acceptAllDocuments(ops, 'brand-applications', a.id);
    const approved = await ops.post(`${API}/growth/brand-applications/${a.id}/approve`).send({});
    expect(approved.status).toBe(200);
    const newBrandId = approved.body.brand.id as string;
    expect(await referralOf({ brandApplicationId: a.id })).toMatchObject({ status: 'JOINED', refereeBrandId: newBrandId });

    const nile = await nileId();
    const walletBefore = await balance(t, { brandWallet: nile });
    await insertOrder(t, { brandId: newBrandId, status: 'DELIVERED' });
    await insertOrder(t, { brandId: newBrandId, status: 'DELIVERED' });
    await ops.post(`${API}/growth/referrals/recheck`).send({});
    const r = await referralOf({ brandApplicationId: a.id });
    expect(r).toMatchObject({ status: 'PAID', bonusCents: 25_000, ledgerReference: `referral:${r.id}:bonus` });
    expect(Math.abs((await balance(t, { brandWallet: nile })) - walletBefore)).toBe(25_000);
    expect(await t.app.get(ReferralsService).pay(r.id)).toBe(false);
    expect(await t.db.select().from(s.ledgerTransactions).where(eq(s.ledgerTransactions.reference, `referral:${r.id}:bonus`))).toHaveLength(1);
    await assertBalanced(t);

    const owner = (await t.login('brandNile')).user;
    expect((await notificationsFor(t, owner.id, 'referral_bonus')).length).toBeGreaterThanOrEqual(1);
    const card = await (await t.as('brandNile')).get(`${API}/growth/referrals/mine`);
    expect(card.body.totals.paid).toBeGreaterThanOrEqual(1);
  });

  it('a rejected application voids the referral; nothing is paid', async () => {
    const a = await submitBrandApplication(t, { referralCode: heroCode });
    await ops.post(`${API}/growth/brand-applications/${a.id}/reject`).send({ reason: 'Products we cannot carry' });
    const r = await referralOf({ brandApplicationId: a.id });
    expect(r).toMatchObject({ status: 'VOID', voidReason: 'Application rejected', bonusCents: 0 });
  });

  it('Ops report lists who invited whom with totals, filterable', async () => {
    const res = await ops.get(`${API}/growth/referrals?referrerType=COURIER`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data.every((r: any) => r.referrer.type === 'COURIER')).toBe(true);
    expect(res.body.data[0].referrer.name).toEqual(expect.any(String));
    expect(res.body.totals.paid).toBeGreaterThanOrEqual(2);
    expect(res.body.totals.paidCents).toBeGreaterThanOrEqual(40_000);
    const paid = await (await t.as('finance')).get(`${API}/growth/referrals?status=PAID`);
    expect(paid.status).toBe(200);
    expect(paid.body.data.every((r: any) => r.status === 'PAID')).toBe(true);
    expect((await ops.get(`${API}/growth/referrals?status=NOPE`)).status).toBe(400);
  });

  it('switched off: codes are not accepted and nothing is paid', async () => {
    await setGrowth(t, { trainingRequired: false, referralsEnabled: false });
    expect((await visitor(t).get(`${PUB}/referral/${heroCode}`)).body).toEqual({ valid: false });
    const a = await submitHeroApplication(t, { referralCode: heroCode });
    expect(await referralOf({ heroApplicationId: a.id })).toBeUndefined();
    expect((await ops.post(`${API}/growth/referrals/recheck`).send({})).body).toEqual({ checked: 0, paid: 0 });
    await setGrowth(t, { trainingRequired: false, heroReferralDeliveries: 2, brandReferralOrders: 2, heroReferralBonusCents: 15_000, brandReferralBonusCents: 25_000 });
  });
});
