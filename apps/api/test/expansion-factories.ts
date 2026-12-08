import { eq } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import * as s from '../src/db/schema';
import { CatalogService } from '../src/modules/fulfillment/catalog.service';
import { StockService } from '../src/modules/fulfillment/stock.service';
import { PricingService } from '../src/modules/pricing/pricing.service';
import { SettingsService } from '../src/modules/settings/settings.service';
import { applyBp } from '@goturtle/shared';
import type { TestContext } from './helpers';
import { hubId, randomPhone, type Agent } from './ops-factories';
import { API } from './money-factories';

export { API };
export const FF = `${API}/fulfillment`;

const letters = (n: number) => Array.from({ length: n }, () => String.fromCharCode(65 + randomInt(26))).join('');

/** The warehouse of a hub (created once, shared by every test file) plus a private block of bins for this test. */
export async function testWarehouse(t: TestContext, hubCode = 'HUB-NSR', bins = 6) {
  const catalog = t.app.get(CatalogService);
  const warehouse = await catalog.createWarehouse({ hubId: await hubId(t, hubCode) }, null);
  const zone = `T${letters(3)}`;
  await catalog.generateLocations(warehouse.id, { zone, aisles: 1, binsPerAisle: bins }, null);
  const bin = (n: number) => `${zone}-01-${String(n).padStart(2, '0')}`;
  return { ...warehouse, zone, bin };
}

export async function createProduct(agent: Agent, overrides: Record<string, unknown> = {}) {
  const res = await agent.post(`${FF}/products`).send({ sku: `SKU-${letters(4)}-${randomInt(1e6)}`, name: 'Black T-shirt (M)', weightGrams: 300, unitValueCents: 25_000, ...overrides });
  if (res.status !== 201) throw new Error(`createProduct failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; sku: string; brandId: string; stock: { available: number } };
}

/** Announce → receive → put away: `qty` sellable units of the product in `bin`. Returns the inbound. */
export async function stockUp(t: TestContext, brand: Agent, warehouse: { id: string }, productId: string, qty: number, bin: string) {
  const hub = await t.as('hub');
  const inb = await brand.post(`${FF}/inbounds`).send({ warehouseId: warehouse.id, items: [{ productId, qty }] });
  if (inb.status !== 201) throw new Error(`inbound failed: ${inb.status} ${JSON.stringify(inb.body)}`);
  const rec = await hub.post(`${FF}/inbounds/${inb.body.id}/receive`).send({ lines: [{ productId, receivedQty: qty }], complete: true });
  if (rec.status !== 200) throw new Error(`receive failed: ${rec.status} ${JSON.stringify(rec.body)}`);
  const put = await hub.post(`${FF}/putaway`).send({ warehouseId: warehouse.id, productId, location: bin, qty });
  if (put.status !== 200) throw new Error(`putaway failed: ${put.status} ${JSON.stringify(put.body)}`);
  return inb.body as { id: string; code: string };
}

export function fulfilmentBody(items: Array<{ productId?: string; sku?: string; qty: number }>, overrides: Record<string, unknown> = {}) {
  return {
    recipient: { name: 'Mona Adel', phone: randomPhone() },
    address: { line: '12 Makram Ebeid St, Nasr City', building: '12' },
    codAmountCents: 60_000,
    items,
    ...overrides,
  };
}

export const stockOf = (t: TestContext, productId: string) => t.app.get(StockService).summary(t.db, productId);
export const reconcile = (t: TestContext, productId: string) => t.app.get(StockService).reconcile(productId);
export const expansionSettings = (t: TestContext) => t.app.get(SettingsService).get('expansion');

/** Fee + VAT exactly as the brand's rate card adds it. */
export async function withVat(t: TestContext, brandId: string, feeCents: number) {
  const { card } = await t.app.get(PricingService).rateCardForBrand(brandId);
  const vatCents = applyBp(feeCents, card.vatBp);
  return { feeCents, vatCents, totalCents: feeCents + vatCents };
}

export async function chargesOf(t: TestContext, brandId: string) {
  return t.db.select().from(s.whCharges).where(eq(s.whCharges.brandId, brandId));
}
