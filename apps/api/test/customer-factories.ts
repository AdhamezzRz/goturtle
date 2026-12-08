import { createHmac, randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { generateTrackingNumber, quote, type OrderStatus } from '@goturtle/shared';
import * as s from '../src/db/schema';
import { PricingService } from '../src/modules/pricing/pricing.service';
import { OrderWorkflowService } from '../src/modules/orders/order-workflow.service';
import { MessagingService } from '../src/modules/customer-experience/messaging.service';
import type { TestContext } from './helpers';
import { bearer, createTestBrand, customerTokenFor, type Agent } from './ops-factories';
import { STAFF_ACTOR } from './money-factories';

export const API = '/api/v1';
export const WA_SECRET = 'cx-test-app-secret';
export type CxOrder = typeof s.orders.$inferSelect;

export const cxPhone = () => `+2010${String(randomInt(10 ** 8)).padStart(8, '0')}`;
export const local = (e164: string) => `0${e164.slice(3)}`;

/** A fresh active brand with a default pickup location and an owner agent. */
export async function cxBrand(t: TestContext) {
  const b = await createTestBrand(t);
  return { ...b, id: b.brandId, owner: await b.login() };
}

/** Inserts an order priced with the brand's rate card, in any status, for a known customer phone. */
export async function cxOrder(
  t: TestContext,
  o: { brandId: string; locationId?: string | null; status?: OrderStatus; codCents?: number; phone?: string; name?: string; deliveredAt?: Date; description?: string; createdAt?: Date; attempts?: number; type?: 'DELIVERY' | 'RETURN' },
): Promise<CxOrder> {
  const [zone] = await t.db.select().from(s.zones).where(eq(s.zones.code, 'CAI-NASR')).limit(1);
  const phone = o.phone ?? cxPhone();
  let [cust] = await t.db.select({ id: s.customers.id }).from(s.customers).where(eq(s.customers.phone, phone)).limit(1);
  if (!cust) [cust] = await t.db.insert(s.customers).values({ phone, name: o.name ?? 'Salma Adel' }).$returningId();
  const cod = o.codCents ?? 0;
  const { card } = await t.app.get(PricingService).rateCardForBrand(o.brandId);
  const q = quote(card, { tier: zone.tier, serviceLevel: 'STANDARD', type: 'DELIVERY', weightGrams: 1000, paymentMethod: cod > 0 ? 'COD' : 'PREPAID', codAmountCents: cod, declaredValueCents: 0, feesPaidBy: 'BRAND' });
  const status = o.status ?? 'CREATED';
  const [row] = await t.db
    .insert(s.orders)
    .values({
      trackingNumber: generateTrackingNumber(), brandId: o.brandId, status, type: o.type ?? 'DELIVERY', customerId: cust.id, recipientName: o.name ?? 'Salma Adel', recipientPhone: phone,
      addressLine: '14 Abbas El Akkad, Nasr City', building: '14', floor: '5', apartment: '12', zoneId: zone.id, pickupLocationId: o.locationId ?? null,
      paymentMethod: cod > 0 ? 'COD' : 'PREPAID', codAmountCents: cod, collectCents: cod, collectedCents: status === 'DELIVERED' ? cod : 0, weightGrams: 1000,
      shippingFeeCents: q.shippingFeeCents, codFeeCents: q.codFeeCents, extraFeesCents: q.extraFeesCents, vatCents: q.vatCents, totalFeesCents: q.totalFeesCents,
      packageDescription: o.description ?? 'Linen shirt', attempts: o.attempts ?? 0,
      deliveredAt: status === 'DELIVERED' ? o.deliveredAt ?? new Date() : null,
      ...(o.createdAt ? { createdAt: o.createdAt } : {}),
    })
    .$returningId();
  return reload(t, row.id);
}

export async function reload(t: TestContext, id: string): Promise<CxOrder> {
  return (await t.db.select().from(s.orders).where(eq(s.orders.id, id)).limit(1))[0];
}

/** A verified customer session for the order's phone. */
export async function customerOf(t: TestContext, o: Pick<CxOrder, 'recipientPhone' | 'trackingNumber'>): Promise<Agent> {
  return bearer(t, await customerTokenFor(t, o.recipientPhone, o.trackingNumber));
}

/** Moves an order to a hero's hands through the real workflow. */
export async function assignTo(t: TestContext, orderId: string, hero: { id: string; hubId: string }, out = false) {
  const wf = t.app.get(OrderWorkflowService);
  await wf.transition(orderId, 'RECEIVED_AT_HUB', STAFF_ACTOR, { hubId: hero.hubId });
  await wf.transition(orderId, 'ASSIGNED', STAFF_ACTOR, { courierId: hero.id });
  if (out) await wf.transition(orderId, 'OUT_FOR_DELIVERY', STAFF_ACTOR, { courierId: hero.id });
  return reload(t, orderId);
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 4000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 60));
  }
}

// ---------------------------------------------------------------------------
//  WhatsApp Cloud webhook bodies
// ---------------------------------------------------------------------------

export const waBody = (value: Record<string, unknown>) => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', ...value } }] }] });
export const waText = (fromE164: string, text: string, id = `wamid.in.${randomInt(1e12)}`) => waBody({ messages: [{ from: fromE164.replace('+', ''), id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] });
export const waStatus = (id: string, status: string, extra: Record<string, unknown> = {}) => waBody({ statuses: [{ id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: '201000000000', ...extra }] });

/** POSTs a signed webhook body exactly as Meta would. */
export function postWebhook(t: TestContext, body: unknown, opts: { signature?: string } = {}) {
  process.env.WHATSAPP_APP_SECRET = WA_SECRET;
  const raw = JSON.stringify(body);
  const signature = opts.signature ?? `sha256=${createHmac('sha256', WA_SECRET).update(raw).digest('hex')}`;
  return t.http().post(`${API}/integrations/whatsapp/webhook`).set('Content-Type', 'application/json').set('X-Hub-Signature-256', signature).send(raw);
}

/** A WhatsApp message row as the real provider would have left it. */
export async function sentWhatsApp(t: TestContext, o: { to?: string; providerMessageId?: string; sentMinutesAgo?: number; provider?: string; template?: string; orderId?: string | null }) {
  const sentAt = new Date(Date.now() - (o.sentMinutesAgo ?? 0) * 60_000);
  const [row] = await t.db
    .insert(s.notifications)
    .values({
      channel: 'WHATSAPP', recipient: o.to ?? cxPhone(), template: o.template ?? 'out_for_delivery', locale: 'ar', body: 'شحنتك في الطريق', status: 'SENT',
      provider: o.provider ?? 'whatsapp_cloud', providerMessageId: o.providerMessageId ?? `wamid.out.${randomInt(1e12)}`, attempts: 1, sentAt, orderId: o.orderId ?? null,
      data: { vars: { name: 'Salma', tn: 'GT0000000000', hero: 'Ahmed', link: 'https://x.test/t' } }, createdAt: sentAt,
    })
    .$returningId();
  return row.id;
}

export async function notification(t: TestContext, id: string) {
  return (await t.db.select().from(s.notifications).where(eq(s.notifications.id, id)).limit(1))[0];
}

export const messaging = (t: TestContext) => t.app.get(MessagingService);
