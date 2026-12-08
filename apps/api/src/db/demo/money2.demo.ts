/* eslint-disable no-console */
import type { INestApplicationContext } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { ROLE_PERMISSIONS, slotAdherence, type UserRole } from '@goturtle/shared';
import type { Db } from '../client';
import { brands, couriers, customers, deliverySlots, orderSlots, orders, paymentTransactions, settlements, surchargeRules, users, zones } from '../schema';
import { newId } from '../columns';
import { DB } from '../../core/database.module';
import { cairoDateTime, cairoToday } from '../helpers';
import type { ActorContext } from '../../common/actor';
import type { Principal } from '../../common/principal';
import { LedgerService } from '../../core/ledger/ledger.service';
import { OrdersService } from '../../modules/orders/orders.service';
import { OrderWorkflowService } from '../../modules/orders/order-workflow.service';
import { SettingsService } from '../../modules/settings/settings.service';
import { CashService } from '../../modules/cash/cash.service';
import { CashoutsService } from '../../modules/payouts/cashouts.service';
import { HeroAdvancesService } from '../../modules/payouts/hero-advances.service';
import { SurchargesService } from '../../modules/surcharges/surcharges.service';
import { TimeSlotsService, SLOT_BOOKABLE } from '../../modules/time-slots/time-slots.service';
import { EInvoicingService } from '../../modules/e-invoicing/e-invoicing.service';
import { PaymentsService } from '../../modules/payments/payments.service';
import { PaymobLiveService } from '../../modules/paymob-live/paymob-live.service';
import { paymobConcatFromObject, paymobHmac } from '../../modules/payments/paymob';
import { addDays } from '../../modules/couriers/workforce.util';

const META = { ip: '127.0.0.1', userAgent: 'money2-demo' };
/** Created last: once it exists the demo is complete and is skipped. */
const MARKER = 'YEAR-END-PEAK';
/** Brand reference of the demo's own orders: "<BRAND>-MN2-<n>". */
const REF = 'MN2';
const DEMO_HMAC = 'goturtle-demo-only-hmac';

type UserRow = typeof users.$inferSelect;
type Hero = typeof couriers.$inferSelect & { name: string };

function principal(u: UserRow, actorType: 'STAFF' | 'BRAND' | 'COURIER', courierId: string | null = null): Principal {
  return {
    kind: 'user', userId: u.id, name: u.name, role: u.role, actorType, brandId: u.brandId ?? null, courierId, hubId: null,
    permissions: ROLE_PERMISSIONS[u.role as UserRole],
  };
}

/**
 * v1.2 money demo: hero payout methods, cash-outs in every state and a paid
 * batch, hero advances (active, repaid, pending, rejected), peak / iftar /
 * busy-zone surcharges, delivery windows with bookings and an adherence
 * history, ETA e-invoices (sandbox) with a credit note, and Paymob gateway
 * transactions (paid, refunded, failed, wrong mode, unknown) reconciled.
 * Everything goes through the real services so the ledger stays balanced.
 * Idempotent: skipped once the surcharge rule YEAR-END-PEAK exists.
 */
export async function seedMoney2Demo(app: INestApplicationContext): Promise<void> {
  const db = app.get<Db>(DB);
  const ledger = app.get(LedgerService);

  const [done] = await db.select({ id: surchargeRules.id }).from(surchargeRules).where(eq(surchargeRules.code, MARKER)).limit(1);
  if (done) {
    console.log('• money v1.2 demo already seeded — skipping');
    await assertBalanced(ledger);
    return;
  }

  const userByPhone = async (phone: string) => (await db.select().from(users).where(eq(users.phone, phone)).limit(1))[0];
  const [opsUser, financeUser] = [await userByPhone('+201000000001'), await userByPhone('+201000000004')];
  const brandRows = await db.select().from(brands).where(inArray(brands.code, ['CGAD', 'NILE']));
  const cgad = brandRows.find((b) => b.code === 'CGAD');
  const nile = brandRows.find((b) => b.code === 'NILE');
  if (!opsUser || !financeUser || !cgad || !nile) {
    console.log('• money v1.2 demo: base demo data missing (staff or CGAD/NILE brands) — skipped');
    return;
  }
  const owners = await db.select().from(users).where(and(eq(users.role, 'BRAND_OWNER'), inArray(users.brandId, [cgad.id, nile.id])));
  const heroRows = await db
    .select({ hero: couriers, name: users.name, user: users })
    .from(couriers)
    .innerJoin(users, eq(users.id, couriers.userId))
    .where(and(eq(couriers.status, 'ACTIVE'), sql`${couriers.code} like 'HR-%'`))
    .orderBy(couriers.code);
  const heroes: Hero[] = heroRows.map((r) => ({ ...r.hero, name: r.name }));
  const heroUser = new Map(heroRows.map((r) => [r.hero.id, r.user]));

  const settings = app.get(SettingsService, { strict: false });
  const cash = app.get(CashService, { strict: false });
  const cashouts = app.get(CashoutsService, { strict: false });
  const advances = app.get(HeroAdvancesService, { strict: false });
  const surcharges = app.get(SurchargesService, { strict: false });
  const slots = app.get(TimeSlotsService, { strict: false });
  const eta = app.get(EInvoicingService, { strict: false });
  const payments = app.get(PaymentsService, { strict: false });
  const gateway = app.get(PaymobLiveService, { strict: false });
  const ordersSvc = app.get(OrdersService, { strict: false });
  const workflow = app.get(OrderWorkflowService, { strict: false });

  const ops = principal(opsUser, 'STAFF');
  const finance = principal(financeUser, 'STAFF');
  const staff: ActorContext = { actorType: 'STAFF', actorId: opsUser.id, name: opsUser.name };
  const heroP = (h: Hero) => principal(heroUser.get(h.id)!, 'COURIER', h.id);
  const ownerOf = (brandId: string) => owners.find((u) => u.brandId === brandId);
  const stats = { cashouts: 0, advances: 0, rules: 0, windows: 0, bookings: 0, history: 0, invoices: 0, gateway: 0, skipped: 0 };
  const warn = (what: string, err: unknown) => {
    stats.skipped++;
    console.warn(`  money v1.2 demo: ${what} skipped — ${(err as Error).message}`);
  };
  const today = cairoToday();

  // ------------------------------------------------------------------ 1. ETA issuer settings (sandbox adapters)
  try {
    await settings.set('money2', {
      etaEnabled: true,
      etaIssuerTaxId: '100200300',
      etaIssuerName: 'GoTurtle Logistics S.A.E.',
      etaActivityCode: '5320',
      etaBranchId: '0',
      etaBranchGovernate: 'Cairo',
      etaBranchCity: 'Nasr City',
      etaBranchStreet: 'Makram Ebeid St.',
      etaBranchBuilding: '14',
      etaItemCodes: [
        { key: 'shipping', codeType: 'EGS', code: 'EG-100200300-SHIP', description: 'Parcel delivery service', unitType: 'EA' },
        { key: 'cod', codeType: 'EGS', code: 'EG-100200300-COD', description: 'Cash on delivery collection service', unitType: 'EA' },
        { key: 'return', codeType: 'EGS', code: 'EG-100200300-RTN', description: 'Return to sender service', unitType: 'EA' },
        { key: 'surcharge', codeType: 'EGS', code: 'EG-100200300-PEAK', description: 'Peak period surcharge', unitType: 'EA' },
        { key: 'slot', codeType: 'EGS', code: 'EG-100200300-SLOT', description: 'Delivery time window', unitType: 'EA' },
        { key: 'weight', codeType: 'EGS', code: 'EG-100200300-WGT', description: 'Extra weight charge', unitType: 'EA' },
        { key: 'other', codeType: 'EGS', code: 'EG-100200300-OTH', description: 'Other logistics service', unitType: 'EA' },
      ],
    }, finance, META);
  } catch (err) {
    warn('ETA settings', err);
  }

  // ------------------------------------------------------------------ 2. hero cash-outs
  // Heroes hand their COD cash in at the hub first: cash they still hold is never paid out.
  const candidates = heroes.filter((h) => ['HR-00005', 'HR-00007', 'HR-00009', 'HR-00010', 'HR-00004', 'HR-00003'].includes(h.code));
  for (const h of candidates) {
    const [row] = await db.select({ cents: couriers.cashOnHandCents }).from(couriers).where(eq(couriers.id, h.id)).limit(1);
    if (!row || row.cents <= 0) continue;
    try {
      await cash.record({ courierId: h.id, amountCents: row.cents, method: 'CASH_AT_HUB', notes: 'End-of-day cash handover' }, ops, META);
    } catch (err) {
      warn(`cash handover ${h.code}`, err);
    }
  }
  const withBalance: Array<{ hero: Hero; available: number }> = [];
  for (const h of candidates) {
    const b = await cashouts.balance(h.id);
    if (b.maxCashoutCents >= 10_000) withBalance.push({ hero: h, available: b.maxCashoutCents });
  }
  const methodPlan = [
    { type: 'VODAFONE_CASH', label: 'Vodafone Cash', walletPhone: '01012345678' },
    { type: 'INSTAPAY', label: 'InstaPay', instapayAddress: 'hero.pay@instapay' },
    { type: 'BANK', label: 'Banque Misr', bankName: 'Banque Misr', accountName: '', accountNumber: '1230004567', iban: 'EG380019000500000000263180002' },
    { type: 'WALLET', label: 'Etisalat Cash', walletPhone: '01198765432' },
    { type: 'VODAFONE_CASH', label: 'Vodafone Cash', walletPhone: '01055501234' },
    { type: 'INSTAPAY', label: 'InstaPay', instapayAddress: 'turtle.hero@instapay' },
  ] as const;
  const requested: Array<{ id: string; hero: Hero; type: string }> = [];
  for (const [i, { hero: h, available }] of withBalance.entries()) {
    const plan = methodPlan[i % methodPlan.length];
    try {
      const m = await cashouts.addMethod(h.id, { ...plan, ...(plan.type === 'BANK' ? { accountName: h.name } : {}), isDefault: true }, heroP(h), META);
      const methodId = m.id;
      const amount = Math.max(5_000, Math.floor((available * 0.6) / 100) * 100);
      const c = await cashouts.request(h.id, { amountCents: Math.min(amount, available), methodId, idempotencyKey: `demo-m2-${h.code}` }, heroP(h), META);
      requested.push({ id: c.id, hero: h, type: plan.type });
      stats.cashouts++;
    } catch (err) {
      warn(`cash-out ${h.code}`, err);
    }
  }
  // States: 1st and 5th paid in a batch, 2nd exported (waiting for the transfer), 3rd rejected, 4th waiting for review, 6th approved.
  try {
    const [a, b, c, , e, f] = requested;
    if (c) await cashouts.reject(c.id, 'Bank account name does not match the hero ID — please update the payout method', finance, META);
    for (const x of [a, b, e, f]) if (x) await cashouts.approve(x.id, finance, META);
    const vf = [a, e].filter((x): x is NonNullable<typeof x> => !!x);
    if (vf.length) {
      const file = await cashouts.exportBatch({ ids: vf.map((x) => x.id) }, finance, META);
      await cashouts.payBatch(file.batch.id, `VF-BULK-${today.replace(/-/g, '')}-01`, finance, META);
    }
    if (b) await cashouts.exportBatch({ ids: [b.id] }, finance, META);
  } catch (err) {
    warn('cash-out approvals', err);
  }

  // ------------------------------------------------------------------ 3. hero advances (eligibility relaxed for the demo, then restored)
  const before = await settings.get('money2');
  try {
    await settings.set('money2', { advanceMinTenureDays: 0, advanceMinDeliveries: 20 }, finance, META);
    const pick = async (codes: string[]) => {
      for (const code of codes) {
        const h = heroes.find((x) => x.code === code);
        if (!h) continue;
        const el = await advances.eligibility(h.id);
        if (el.eligible) return { hero: h, limit: el.limitCents };
      }
      return null;
    };
    const used = new Set<string>();
    const next = async (codes: string[]) => {
      const r = await pick(codes.filter((c) => !used.has(c)));
      if (r) used.add(r.hero.code);
      return r;
    };
    const pool = ['HR-00006', 'HR-00007', 'HR-00008', 'HR-00010', 'HR-00009', 'HR-00005', 'HR-00002', 'HR-00001'];
    const reasons = ['School fees for my daughter', 'Motorbike repair after an accident', 'Rent before the end of the month', 'Medical bills'];
    const req = async (r: { hero: Hero; limit: number }, i: number) => {
      if (!(await cashouts.listMethods(r.hero.id)).length) {
        await cashouts.addMethod(r.hero.id, { type: 'VODAFONE_CASH', label: 'Vodafone Cash', walletPhone: `0101${String(4_000_000 + i * 1_111).padStart(7, '0')}`, isDefault: true }, heroP(r.hero), META);
      }
      return (await advances.request(r.hero.id, { amountCents: Math.max(10_000, Math.floor((r.limit * 0.8) / 1000) * 1000), reason: reasons[i % reasons.length] }, heroP(r.hero), META)) as { id: string };
    };
    // Active, paid from the hub treasury.
    const active = await next(pool);
    if (active) {
      const a = await req(active, 0);
      await advances.approve(a.id, { cash: true, note: 'Paid at Nasr City hub' }, finance, META);
      stats.advances++;
    }
    // Repaid in full at the hub.
    const repaid = await next(pool);
    if (repaid) {
      const a = await req(repaid, 1);
      await advances.approve(a.id, { paymentReference: `IPN-${Date.now().toString(36).toUpperCase()}`, note: 'Sent to the hero payout method' }, finance, META);
      const det = (await advances.detail(a.id)) as { amountCents: number; repaidCents: number };
      await advances.repayManually(a.id, { amountCents: det.amountCents - det.repaidCents, source: 'CASH', note: 'Repaid in cash at the hub' }, finance, META);
      stats.advances++;
    }
    // Rejected, then a pending request waiting for Finance.
    const rejected = await next(pool);
    if (rejected) {
      const a = await req(rejected, 2);
      await advances.reject(a.id, 'Outstanding cash shortage must be settled first', finance, META);
      stats.advances++;
    }
    const pending = await next(pool);
    if (pending) {
      await req(pending, 3);
      stats.advances++;
    }
  } catch (err) {
    warn('hero advances', err);
  } finally {
    await settings.set('money2', { advanceMinTenureDays: before.advanceMinTenureDays, advanceMinDeliveries: before.advanceMinDeliveries }, finance, META).catch((err) => warn('restore advance settings', err));
  }

  // ------------------------------------------------------------------ 4. delivery windows
  const topZones = await db
    .select({ id: zones.id, code: zones.code, n: sql<number>`count(${orders.id})`.mapWith(Number) })
    .from(zones)
    .innerJoin(orders, eq(orders.zoneId, zones.id))
    .where(eq(zones.isActive, true))
    .groupBy(zones.id, zones.code)
    .orderBy(desc(sql`count(${orders.id})`))
    .limit(4);
  const windowPlan = [
    { start: '10:00', end: '13:00', capacity: 25, priceCents: 0, weekdays: null },
    { start: '13:00', end: '16:00', capacity: 25, priceCents: 0, weekdays: null },
    { start: '16:00', end: '19:00', capacity: 20, priceCents: 0, weekdays: null },
    { start: '19:00', end: '22:00', capacity: 10, priceCents: 1_500, weekdays: [0, 1, 2, 3, 4, 6] }, // not on Fridays
  ];
  for (const z of topZones) {
    for (const w of windowPlan) {
      try {
        await slots.create({ zoneId: z.id, ...w }, ops, META);
        stats.windows++;
      } catch (err) {
        warn(`window ${z.code} ${w.start}`, err);
      }
    }
  }
  const windows = topZones.length ? await db.select().from(deliverySlots).where(inArray(deliverySlots.zoneId, topZones.map((z) => z.id))) : [];
  const windowOf = (zoneId: string, start: string) => windows.find((w) => w.zoneId === zoneId && w.startMinute === Number(start.slice(0, 2)) * 60);
  const tomorrow = addDays(today, 1);
  try {
    // A closed afternoon (hub stock-take) and a smaller evening in the busiest zone.
    if (topZones[0]) {
      const afternoon = windowOf(topZones[0].id, '16:00');
      if (afternoon) await slots.setDay(afternoon.id, addDays(today, 3), { isClosed: true }, ops, META);
      const evening = windowOf(topZones[0].id, '19:00');
      if (evening) await slots.setDay(evening.id, tomorrow, { capacity: 4 }, ops, META);
    }
  } catch (err) {
    warn('window day overrides', err);
  }
  // Book open orders into tomorrow's / the day after's free windows.
  if (topZones.length) {
    const open = await db
      .select({ id: orders.id, zoneId: orders.zoneId })
      .from(orders)
      .where(and(inArray(orders.zoneId, topZones.map((z) => z.id)), inArray(orders.status, [...SLOT_BOOKABLE])))
      .limit(24);
    const starts = ['10:00', '13:00', '16:00'];
    for (const [i, o] of open.entries()) {
      const w = windowOf(o.zoneId, starts[i % starts.length]);
      if (!w) continue;
      const day = addDays(today, 1 + (i % 2));
      try {
        await slots.book(o.id, w.id, day, i % 3 === 0 ? 'CUSTOMER' : 'STAFF', i % 3 === 0 ? null : ops, META);
        stats.bookings++;
      } catch (err) {
        warn('slot booking', err);
      }
    }
  }
  // Adherence history: delivered orders of the last two weeks, mostly inside their window.
  if (windows.length) {
    const { slotGraceMinutes } = await settings.get('money2');
    const delivered = await db
      .select({ id: orders.id, zoneId: orders.zoneId, deliveredAt: orders.deliveredAt })
      .from(orders)
      .leftJoin(orderSlots, eq(orderSlots.orderId, orders.id))
      .where(and(inArray(orders.zoneId, topZones.map((z) => z.id)), eq(orders.status, 'DELIVERED'), isNotNull(orders.deliveredAt), gte(orders.deliveredAt, new Date(Date.now() - 14 * 86_400_000)), sql`${orderSlots.id} is null`))
      .limit(120);
    const hourOf = (d: Date) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', hour12: false }).format(d)) % 24;
    const rows: Array<typeof orderSlots.$inferInsert> = [];
    for (const [i, o] of delivered.entries()) {
      const at = o.deliveredAt!;
      const hour = hourOf(at);
      if (hour < 10 || hour >= 19) continue;
      let start = hour < 13 ? 10 : hour < 16 ? 13 : 16;
      if (i % 7 === 3 && start > 10) start -= 3; // delivered after the window closed
      else if (i % 11 === 5 && start < 16) start += 3; // delivered before the window opened
      const w = windowOf(o.zoneId, `${start}:00`);
      if (!w) continue;
      const day = cairoToday(at);
      const startAt = cairoDateTime(day, `${String(start).padStart(2, '0')}:00`);
      const endAt = cairoDateTime(day, `${String(start + 3).padStart(2, '0')}:00`);
      rows.push({
        id: newId(), orderId: o.id, slotId: w.id, zoneId: o.zoneId, day, startAt, endAt, startMinute: w.startMinute, endMinute: w.endMinute,
        feeCents: 0, source: i % 4 === 0 ? 'CUSTOMER' : 'BRAND', deliveredAt: at, adherence: slotAdherence(at, startAt, endAt, slotGraceMinutes),
      });
    }
    if (rows.length) {
      await db.insert(orderSlots).values(rows);
      stats.history = rows.length;
    }
  }

  // ------------------------------------------------------------------ 5. ETA e-invoices (sandbox submitter)
  const profiles = [
    { brand: cgad, dto: { receiverType: 'B' as const, taxRegistrationNumber: '412345678', legalName: 'Cairo Gadgets LLC', governate: 'Cairo', regionCity: 'Heliopolis', street: 'El Merghany St.', buildingNumber: '27', postalCode: '11341', email: 'accounts@cairogadgets.example' } },
    { brand: nile, dto: { receiverType: 'B' as const, taxRegistrationNumber: '523456789', legalName: 'Nile Home & Living S.A.E.', governate: 'Giza', regionCity: 'Dokki', street: 'Mossadak St.', buildingNumber: '8', postalCode: '12311', email: 'finance@nilehome.example' } },
  ];
  for (const { brand, dto } of profiles) {
    const owner = ownerOf(brand.id);
    try {
      await eta.saveTaxProfile(brand.id, dto, owner ? principal(owner, 'BRAND') : finance, META);
    } catch (err) {
      warn(`tax profile ${brand.code}`, err);
    }
  }
  const finals = await db.select().from(settlements).where(inArray(settlements.status, ['APPROVED', 'PAID'])).orderBy(settlements.createdAt);
  let firstValid: { id: string; netCents: number } | null = null;
  for (const st of finals) {
    try {
      const doc = (await eta.fromSettlement(st.id, finance, META)) as { id: string; status: string; netCents: number };
      stats.invoices++;
      if (!firstValid && doc.status === 'VALID' && st.status === 'PAID') firstValid = { id: doc.id, netCents: doc.netCents };
    } catch (err) {
      warn(`e-invoice for ${st.code}`, err);
    }
  }
  if (firstValid && firstValid.netCents > 1_000) {
    try {
      await eta.creditNote(firstValid.id, { reason: 'Delivery fees waived for two damaged parcels', netCents: Math.max(100, Math.floor(firstValid.netCents / 10 / 100) * 100) }, finance, META);
      stats.invoices++;
    } catch (err) {
      warn('credit note', err);
    }
  }

  // ------------------------------------------------------------------ 6. Paymob gateway transactions (signed with a demo-only secret)
  const savedSecret = process.env.PAYMOB_HMAC_SECRET;
  process.env.PAYMOB_HMAC_SECRET = DEMO_HMAC;
  try {
    const reliable = await db.select().from(customers).where(and(eq(customers.isBlocked, false), sql`${customers.deliveredOrders} >= 1`)).limit(6);
    const zone = topZones[0];
    let n = 0;
    let txSeq = 880_000_000 + Math.floor(Math.random() * 10_000_000);
    const newOrder = async (b: typeof cgad, codEgp: number, product: string) => {
      const c = reliable[n % reliable.length];
      n++;
      const ref = await ordersSvc.create(
        {
          brandId: b.id, brandReference: `${b.code}-${REF}-${String(n).padStart(3, '0')}`, source: 'PORTAL', type: 'DELIVERY', serviceLevel: 'STANDARD',
          recipient: { name: c.name, phone: c.phone },
          address: { line: `${20 + n} Abbas El Akkad St.`, building: String(10 + n), floor: '3', apartment: String(5 + n), zoneId: zone.id },
          package: { description: product, itemsCount: 1, weightGrams: 900, declaredValueCents: 0 },
          paymentMethod: 'COD', codAmountCents: codEgp * 100, feesPaidBy: 'BRAND', pickupLocationId: null, deliveryOtpRequired: false,
        },
        { actorType: 'BRAND', actorId: ownerOf(b.id)?.id ?? opsUser.id, name: ownerOf(b.id)?.name ?? b.name, brandId: b.id },
      );
      // The payment link as the Paymob intention would store it (no outbound call in the demo).
      const [o] = await db.select().from(orders).where(eq(orders.id, ref.id)).limit(1);
      const specialReference = `gt_${o.id}_${Date.now().toString(36)}`;
      const payment = { provider: 'paymob', status: 'PENDING', amountCents: o.collectCents, specialReference, intentionId: `int_demo_${n}`, checkoutUrl: 'https://accept.paymob.com/unifiedcheckout/?demo=1', createdAt: new Date().toISOString() };
      await db.update(orders).set({ metadata: { ...(o.metadata ?? {}), payment } }).where(eq(orders.id, o.id));
      return { id: o.id, amountCents: o.collectCents, ref: specialReference };
    };
    const tx = (ref: string | null, amountCents: number, extra: Record<string, unknown> = {}) => ({
      id: ++txSeq, amount_cents: amountCents, created_at: new Date().toISOString(), currency: 'EGP', error_occured: false, has_parent_transaction: false,
      integration_id: 4_412_870, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
      order: { id: txSeq + 17, merchant_order_id: ref }, owner: 1, pending: false, source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' }, success: true, is_live: false,
      ...extra,
    });
    const send = (obj: Record<string, unknown>) => payments.handleCallback({ type: 'TRANSACTION', obj: obj as never }, paymobHmac(DEMO_HMAC, paymobConcatFromObject(obj as never)));
    if (zone && reliable.length) {
      // Paid online before pickup: the order becomes prepaid.
      const paid = await newOrder(cgad, 1_450, 'Smart watch');
      await send(tx(paid.ref, paid.amountCents, { source_data: { pan: '4987', sub_type: 'Visa', type: 'card' } }));
      // Paid, then the customer cancelled: partial refund (shipping kept).
      const cancelled = await newOrder(nile, 2_200, 'Cotton bed sheets set');
      const ctx = tx(cancelled.ref, cancelled.amountCents);
      await send(ctx);
      await workflow.transition(cancelled.id, 'CANCELLED', staff, { reason: 'CUSTOMER_REQUEST', note: 'Customer cancelled after paying online' });
      const [logged] = await db.select({ id: paymentTransactions.id }).from(paymentTransactions).where(eq(paymentTransactions.providerTxId, String(ctx.id))).limit(1);
      if (logged) await gateway.refund(logged.id, { reason: 'Customer cancelled — shipping fee kept', amountCents: cancelled.amountCents - 5_000 }, finance, META);
      // A declined card, a test card while live is expected… and a payment nobody can match.
      const declined = await newOrder(cgad, 780, 'Bluetooth speaker');
      await send(tx(declined.ref, declined.amountCents, { success: false, data: { message: 'Insufficient funds' } }));
      await send(tx(null, 35_000, { order: { id: txSeq + 99, merchant_order_id: null } }));
      stats.gateway += 4;
      // Reconcile now (normally every 10 minutes for transactions older than 10 minutes).
      await gateway.reconcile(new Date(Date.now() + 11 * 60_000));
    }
  } catch (err) {
    warn('gateway transactions', err);
  } finally {
    if (savedSecret === undefined) delete process.env.PAYMOB_HMAC_SECRET;
    else process.env.PAYMOB_HMAC_SECRET = savedSecret;
  }

  // ------------------------------------------------------------------ 7. surcharge rules (the marker is created last)
  const year = Number(today.slice(0, 4));
  const zoneIds = topZones.slice(0, 2).map((z) => z.id);
  const rules = [
    { code: 'IFTAR-RUSH', nameEn: 'Iftar rush hour', nameAr: 'زحمة الفطار', description: 'Deliveries between 5 and 7 pm', effect: 'FLAT' as const, amountCents: 1_000, hourFrom: 17, hourTo: 19, priority: 20, heroShareBp: 10_000 },
    { code: 'BUSY-ZONE', nameEn: 'Busy zone', nameAr: 'منطقة زحمة', description: "When today's orders in the zone reach 40", effect: 'BP' as const, bp: 1_000, minLoad: 40, zoneIds, priority: 10 },
    { code: 'EID-AL-ADHA', nameEn: 'Eid al-Adha week', nameAr: 'أسبوع عيد الأضحى', effect: 'BP' as const, bp: 2_500, isActive: false, dateFrom: `${year + 1}-05-24`, dateTo: `${year + 1}-05-31`, priority: 40, exclusive: true },
    { code: MARKER, nameEn: 'Year-end peak', nameAr: 'ذروة آخر السنة', description: 'White Friday to New Year', effect: 'BP' as const, bp: 1_500, dateFrom: `${year}-11-20`, dateTo: `${year}-12-31`, priority: 30, heroShareBp: 5_000 },
  ];
  for (const r of rules) {
    try {
      await surcharges.create(r, ops, META);
      stats.rules++;
    } catch (err) {
      warn(`surcharge ${r.code}`, err);
    }
  }

  await assertBalanced(ledger);
  console.log(
    `• money v1.2 demo: ${stats.cashouts} cash-outs, ${stats.advances} advances, ${stats.rules} surcharge rules, ${stats.windows} windows, ${stats.bookings} bookings, ` +
      `${stats.history} past window deliveries, ${stats.invoices} e-invoices, ${stats.gateway} gateway transactions${stats.skipped ? ` (${stats.skipped} skipped)` : ''}`,
  );
}

async function assertBalanced(ledger: LedgerService) {
  const tb = await ledger.trialBalance();
  if (!tb.balanced) throw new Error(`money v1.2 demo: ledger NOT balanced (debits ${tb.totalDebits} ≠ credits ${tb.totalCredits})`);
}
