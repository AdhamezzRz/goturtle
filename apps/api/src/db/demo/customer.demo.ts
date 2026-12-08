/* eslint-disable no-console */
import type { INestApplicationContext } from '@nestjs/common';
import { and, count, eq, inArray, like } from 'drizzle-orm';
import { ROLE_PERMISSIONS } from '@goturtle/shared';
import type { Db } from '../client';
import { brandLocations, brands, couriers, orderEvents, orders, users, zones } from '../schema';
import { DB } from '../../core/database.module';
import type { ActorContext } from '../../common/actor';
import type { Principal } from '../../common/principal';
import { withDeadlockRetry } from '../helpers';
import { OrdersService } from '../../modules/orders/orders.service';
import { OrderWorkflowService } from '../../modules/orders/order-workflow.service';
import { PreferencesService } from '../../modules/customer-experience/preferences.service';
import { ReturnsService } from '../../modules/customer-experience/returns.service';
import { MessagingService } from '../../modules/customer-experience/messaging.service';
import { BotService } from '../../modules/customer-experience/bot.service';

/**
 * Customer-experience demo (v1.2), created through the real services:
 *
 *  - delivery instructions: one set by the customer on the tracking page (at the
 *    hub), one recorded by support for an order already assigned to HR-00003 (so
 *    the hero sees the banner), and a repeat order that picks the remembered ones up
 *  - returns: Bloom Beauty's own policy (store pays, 7 days); a pending return and
 *    a pending exchange for Nile Threads, an approved Bloom return with its pickup
 *    leg and a declined request
 *  - messaging: two opted-out phones (delivery rates come from the queued updates
 *    once the notification job sends them)
 *  - WhatsApp assistant: a simulator conversation (menu → track) and a WhatsApp one
 *
 * HR-00001 (today's demo runsheet) is never touched. Idempotent: skipped when
 * "CX-" orders exist.
 */

const REF = 'CX-';
const H = 3_600_000;
const DAY = 24 * H;
const CUSTOMER: ActorContext = { actorType: 'CUSTOMER', actorId: null, name: 'Customer (tracking page)' };

type Brand = typeof brands.$inferSelect;
type Zone = typeof zones.$inferSelect;
type Hero = typeof couriers.$inferSelect;

export async function seedCustomerDemo(app: INestApplicationContext): Promise<void> {
  const db = app.get<Db>(DB);
  const [{ n: done }] = await db.select({ n: count() }).from(orders).where(like(orders.brandReference, `${REF}%`));
  if (Number(done) > 0) {
    console.log('• customer demo already seeded — skipping');
    return;
  }

  const brandRows = await db.select().from(brands).where(eq(brands.status, 'ACTIVE'));
  const NILE = brandRows.find((b) => b.code === 'NILE');
  const BLOOM = brandRows.find((b) => b.code === 'BLOOM');
  const CGAD = brandRows.find((b) => b.code === 'CGAD');
  const zoneRows = await db.select().from(zones);
  const NASR = zoneRows.find((z) => z.code === 'CAI-NASR');
  const HELIO = zoneRows.find((z) => z.code === 'CAI-HELIO');
  const [hero] = await db.select().from(couriers).where(eq(couriers.code, 'HR-00003')).limit(1);
  const [staffUser] = await db.select().from(users).where(inArray(users.role, ['OPS_MANAGER', 'SUPER_ADMIN'])).orderBy(users.role).limit(1);
  if (!NILE || !BLOOM || !CGAD || !NASR || !HELIO || !hero || !staffUser) {
    console.log('• customer demo: base network / demo brands missing — skipped');
    return;
  }

  const ordersSvc = app.get(OrdersService, { strict: false });
  const workflow = app.get(OrderWorkflowService, { strict: false });
  const prefs = app.get(PreferencesService, { strict: false });
  const returns = app.get(ReturnsService, { strict: false });
  const messaging = app.get(MessagingService, { strict: false });
  const bot = app.get(BotService, { strict: false });

  const meta = { ip: null, userAgent: 'demo-seed' };
  const principalOf = (u: typeof users.$inferSelect, actorType: 'STAFF' | 'BRAND'): Principal => ({
    kind: 'user', userId: u.id, name: u.name, role: u.role, actorType, brandId: u.brandId ?? null, courierId: null, hubId: null, permissions: ROLE_PERMISSIONS[u.role],
  });
  const staff: ActorContext = { actorType: 'STAFF', actorId: staffUser.id, name: staffUser.name };
  const staffPrincipal = principalOf(staffUser, 'STAFF');
  const owners = await db.select().from(users).where(and(eq(users.role, 'BRAND_OWNER'), inArray(users.brandId, [NILE.id, BLOOM.id, CGAD.id])));
  const ownerOf = (b: Brand) => owners.find((u) => u.brandId === b.id);
  const brandActor = (b: Brand): ActorContext => ({ actorType: 'BRAND', actorId: ownerOf(b)?.id ?? null, name: ownerOf(b)?.name ?? b.name, brandId: b.id });
  const brandPrincipal = (b: Brand): Principal => (ownerOf(b) ? principalOf(ownerOf(b)!, 'BRAND') : staffPrincipal);
  const [heroUser] = await db.select().from(users).where(eq(users.id, hero.userId)).limit(1);
  const heroActor: ActorContext = { actorType: 'COURIER', actorId: hero.userId, name: heroUser?.name ?? hero.code, courierId: hero.id };
  const locations = await db.select().from(brandLocations).where(eq(brandLocations.isDefault, true));

  const stats = { orders: 0, preferences: 0, returns: 0, approved: 0, optOuts: 0, botTurns: 0, errors: 0 };
  let seq = 0;
  const step = async (label: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      stats.errors++;
      if (stats.errors <= 5) console.warn(`  customer demo step "${label}" skipped:`, (err as Error).message);
    }
  };

  /** Creates an order as the brand and back-dates its creation. */
  async function order(b: Brand, z: Zone, o: { name: string; phone: string; line: string; cod: number; desc: string; createdAgo: number }) {
    seq++;
    const ref = await ordersSvc.create(
      {
        brandId: b.id,
        brandReference: `${REF}${b.code}-${String(seq).padStart(3, '0')}`,
        source: 'PORTAL',
        recipient: { name: o.name, phone: o.phone },
        address: { line: o.line, building: String(10 + seq), floor: String(1 + (seq % 7)), apartment: String(3 + (seq % 11)), zoneId: z.id, lat: null, lng: null },
        package: { description: o.desc, itemsCount: 1, weightGrams: 800 },
        paymentMethod: 'COD',
        codAmountCents: o.cod * 100,
        pickupLocationId: locations.find((l) => l.brandId === b.id)?.id ?? null,
      },
      brandActor(b),
    );
    stats.orders++;
    const createdAt = new Date(Date.now() - o.createdAgo);
    await withDeadlockRetry(async () => {
      await db.update(orders).set({ createdAt }).where(eq(orders.id, ref.id));
      await db.update(orderEvents).set({ createdAt }).where(and(eq(orderEvents.orderId, ref.id), eq(orderEvents.status, 'CREATED')));
    });
    return { id: ref.id, trackingNumber: ref.trackingNumber, createdAt };
  }

  const toHub = (id: string, z: Zone, at: Date) => workflow.transition(id, 'RECEIVED_AT_HUB', staff, { hubId: z.hubId, at, isPublic: true });

  /** Hub → hero → delivered `daysAgo`, the hero handing over the COD. */
  async function delivered(b: Brand, z: Zone, h: Hero, o: { name: string; phone: string; line: string; cod: number; desc: string; daysAgo: number }) {
    const r = await order(b, z, { ...o, createdAgo: (o.daysAgo + 1) * DAY });
    const out = new Date(Date.now() - o.daysAgo * DAY - 4 * H);
    await toHub(r.id, z, new Date(out.getTime() - 12 * H));
    await workflow.transition(r.id, 'ASSIGNED', staff, { courierId: h.id, at: new Date(out.getTime() - H) });
    await workflow.transition(r.id, 'OUT_FOR_DELIVERY', heroActor, { at: out });
    const [row] = await db.select().from(orders).where(eq(orders.id, r.id)).limit(1);
    await workflow.transition(r.id, 'DELIVERED', heroActor, { at: new Date(out.getTime() + 2 * H), delivery: { collectedCents: row.collectCents, receivedBy: row.recipientName } });
    return r;
  }

  // ------------------------------------------------------------------ delivery instructions
  const botPhone = '01033300111';
  await step('instructions from the tracking page', async () => {
    const r = await order(NILE, NASR, { name: 'مي عبد الرحمن', phone: botPhone, line: '12 شارع الطيران، مدينة نصر', cod: 890, desc: 'Linen dress', createdAgo: 20 * H });
    await toHub(r.id, NASR, new Date(Date.now() - 6 * H));
    await prefs.save(r.id, { leaveWith: 'DOORMAN', leaveWithName: 'عم سيد', callBeforeArrival: true, timeWindow: 'EVENING', landmark: 'جنب سعودي ماركت' }, CUSTOMER, 'TRACKING', { remember: true, meta });
    stats.preferences++;
  });

  await step('instructions recorded by support, order with HR-00003', async () => {
    const r = await order(CGAD, NASR, { name: 'Omar Khaled', phone: '01133300222', line: '5 Abbas El Akkad St, Nasr City', cod: 2150, desc: 'Wireless earbuds', createdAgo: 18 * H });
    await toHub(r.id, NASR, new Date(Date.now() - 5 * H));
    await workflow.transition(r.id, 'ASSIGNED', staff, { courierId: hero.id, at: new Date(Date.now() - 2 * H) });
    await prefs.save(r.id, { doNotRingBell: true, callBeforeArrival: true, altPhone: '01233300223', safePlaceNote: 'Baby sleeping — knock softly, 3rd floor' }, staff, 'STAFF', { meta });
    stats.preferences++;
  });

  await step('remembered on a repeat order', async () => {
    // Same customer and zone as the first order: the order.created listener applies the saved choices.
    await order(NILE, NASR, { name: 'مي عبد الرحمن', phone: botPhone, line: '12 شارع الطيران، مدينة نصر', cod: 640, desc: 'Cotton scarf', createdAgo: 2 * H });
  });

  // ------------------------------------------------------------------ returns & exchanges
  await step('Bloom return policy', async () => {
    await returns.setPolicy(brandPrincipal(BLOOM), { enabled: true, windowDays: 7, feePayer: 'BRAND', exchangeAllowed: false, autoApprove: false, allowedReasons: ['DAMAGED', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'MISSING_PARTS'], brandId: BLOOM.id }, meta);
  });

  await step('pending return (Nile Threads)', async () => {
    const r = await delivered(NILE, HELIO, hero, { name: 'Salma Hany', phone: '01033300333', line: '8 El Merghany St, Heliopolis', cod: 1150, desc: 'Denim jacket', daysAgo: 2 });
    await returns.request(r.id, { type: 'RETURN', reason: 'SIZE_FIT', note: 'The jacket is too tight on the shoulders.' }, CUSTOMER, 'TRACKING', meta);
    stats.returns++;
  });

  await step('pending exchange over WhatsApp (Nile Threads)', async () => {
    const r = await delivered(NILE, NASR, hero, { name: 'كريم محمود', phone: '01033300444', line: '3 شارع مصطفى النحاس، مدينة نصر', cod: 720, desc: 'Polo shirt', daysAgo: 3 });
    await returns.request(r.id, { type: 'EXCHANGE', reason: 'SIZE_FIT', note: 'محتاج مقاس L بدل M' }, { ...CUSTOMER, name: 'كريم محمود (WhatsApp)' }, 'WHATSAPP', meta);
    stats.returns++;
  });

  await step('approved return with its pickup (Bloom Beauty)', async () => {
    const r = await delivered(BLOOM, HELIO, hero, { name: 'Nour Ashraf', phone: '01233300555', line: '21 Baghdad St, Heliopolis', cod: 480, desc: 'Face serum set', daysAgo: 4 });
    const req = await returns.request(r.id, { type: 'RETURN', reason: 'DAMAGED', note: 'One bottle arrived cracked and leaking.' }, CUSTOMER, 'TRACKING', meta);
    stats.returns++;
    await returns.decideApprove(req.id, brandActor(BLOOM), { note: 'Sorry about that — a hero will collect it tomorrow.', meta });
    stats.approved++;
  });

  await step('declined request (Nile Threads)', async () => {
    const r = await delivered(NILE, HELIO, hero, { name: 'Hossam Farid', phone: '01133300666', line: '40 Cleopatra St, Heliopolis', cod: 560, desc: 'Leather belt', daysAgo: 6 });
    const req = await returns.request(r.id, { type: 'RETURN', reason: 'CHANGED_MIND' }, CUSTOMER, 'TRACKING', meta);
    stats.returns++;
    await returns.reject(req.id, brandPrincipal(NILE), 'The belt was worn and the tag removed.', meta);
  });

  // ------------------------------------------------------------------ messaging
  await step('opt-outs', async () => {
    if (await messaging.optOut('01033300777', 'OPS', { note: 'Asked on a support call to stop updates', principal: staffPrincipal, meta })) stats.optOuts++;
    if (await messaging.optOut('01133300888', 'WHATSAPP')) stats.optOuts++;
  });

  // ------------------------------------------------------------------ WhatsApp assistant
  await step('simulator conversation', async () => {
    for (const text of ['hi', '1']) {
      await bot.simulate(botPhone, text);
      stats.botTurns++;
    }
  });

  await step('WhatsApp conversation', async () => {
    for (const [i, text] of ['السلام عليكم', 'فين شحنتي'].entries()) {
      await bot.handle({ channel: 'WHATSAPP', from: '201033300444', text, providerMessageId: `wamid.demo.cx.${i}` });
      stats.botTurns++;
    }
  });

  console.log(
    `• customer demo: ${stats.orders} orders, ${stats.preferences} instruction sets, ${stats.returns} return requests (${stats.approved} approved), ` +
      `${stats.optOuts} opt-outs, ${stats.botTurns} assistant turns${stats.errors ? `, ${stats.errors} steps skipped` : ''}`,
  );
}
