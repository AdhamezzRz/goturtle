import { and, eq } from 'drizzle-orm';
import { auditLogs, whStockMovements } from '../src/db/schema';
import { cairoToday } from '../src/db/helpers';
import { addDays } from '../src/modules/orders/ops-kit';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { assertBalanced, moneyBrand, wallet } from './money-factories';
import { chargesOf, createProduct, expansionSettings, FF, reconcile, stockOf, stockUp, testWarehouse, withVat } from './expansion-factories';

describe('Fulfilment — warehouses, products, inbound, put-away, counts (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof moneyBrand>>;
  let other: Awaited<ReturnType<typeof moneyBrand>>;
  let wh: Awaited<ReturnType<typeof testWarehouse>>;

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await moneyBrand(t, { withStaff: true });
    other = await moneyBrand(t);
    wh = await testWarehouse(t);
  });
  afterAll(() => t.close());

  describe('warehouses & locations', () => {
    it('one warehouse per hub, with system locations; brands can list, not create', async () => {
      const ops = await t.as('ops');
      const dup = await ops.post(`${FF}/warehouses`).send({ hubId: wh.hubId });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('WAREHOUSE_EXISTS');
      const list = await brand.owner.get(`${FF}/warehouses`);
      expect(list.status).toBe(200);
      expect(list.body.find((w: any) => w.id === wh.id)).toMatchObject({ code: wh.code, hub: { code: 'HUB-NSR' } });
      expect((await brand.owner.post(`${FF}/warehouses`).send({ hubId: wh.hubId })).status).toBe(403);
      const locs = await ops.get(`${FF}/warehouses/${wh.id}/locations`);
      expect(locs.body.filter((l: any) => l.kind !== 'STORAGE').map((l: any) => l.code).sort()).toEqual(['DMG', 'DOCK', 'PACK']);
      expect(locs.body.filter((l: any) => l.zone === wh.zone)).toHaveLength(6);
      expect((await brand.owner.get(`${FF}/warehouses/${wh.id}/locations`)).status).toBe(403);
    });

    it('generates bins idempotently and validates input', async () => {
      const ops = await t.as('ops');
      const again = await ops.post(`${FF}/warehouses/${wh.id}/locations/generate`).send({ zone: wh.zone, aisles: 1, binsPerAisle: 8 });
      expect(again.body).toEqual({ created: 2, skipped: 6 });
      expect((await ops.post(`${FF}/warehouses/${wh.id}/locations/generate`).send({ zone: 'toolongzone', aisles: 0, binsPerAisle: 1 })).status).toBe(400);
      expect((await ops.post(`${FF}/warehouses/${wh.id}/locations`).send({ code: wh.bin(1) })).status).toBe(409);
      expect((await (await t.as('hub')).post(`${FF}/warehouses/${wh.id}/locations`).send({ code: 'X-99' })).status).toBe(403);
    });
  });

  describe('products', () => {
    it('brand creates products; SKU is unique per brand; other brands cannot see them', async () => {
      const p = await createProduct(brand.owner, { sku: 'tee-blk-m', barcode: '622000111', lowStockThreshold: 5, dimensionsCm: { l: 30, w: 20, h: 3 } });
      expect(p).toMatchObject({ sku: 'TEE-BLK-M', brandId: brand.id, stock: { available: 0, reserved: 0 }, lowStock: true });
      const dup = await brand.owner.post(`${FF}/products`).send({ sku: 'TEE-BLK-M', name: 'Again' });
      expect(dup.status).toBe(409);
      expect(dup.body.code).toBe('DUPLICATE_SKU');
      // the same SKU is fine for another brand
      expect((await other.owner.post(`${FF}/products`).send({ sku: 'TEE-BLK-M', name: 'Theirs' })).status).toBe(201);
      expect((await other.owner.get(`${FF}/products/${p.id}`)).status).toBe(404);
      expect((await other.owner.patch(`${FF}/products/${p.id}`).send({ name: 'Hijack' })).status).toBe(404);
      const list = await other.owner.get(`${FF}/products`);
      expect(list.body.data.every((r: any) => r.brandId === other.id)).toBe(true);
      const upd = await brand.staff!.patch(`${FF}/products/${p.id}`).send({ name: 'Black tee (M)', lowStockThreshold: 3 });
      expect(upd.body).toMatchObject({ name: 'Black tee (M)', lowStockThreshold: 3 });
      const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.entity, 'Product'), eq(auditLogs.entityId, p.id), eq(auditLogs.action, 'product.update')));
      expect(audit).toBeTruthy();
    });

    it('validates product input and requires a brand for staff', async () => {
      expect((await brand.owner.post(`${FF}/products`).send({ sku: 'bad sku!', name: 'x' })).status).toBe(400);
      expect((await brand.owner.post(`${FF}/products`).send({ sku: 'OK-1', name: 'Fine', weightGrams: -5 })).status).toBe(400);
      const ops = await t.as('ops');
      const res = await ops.post(`${FF}/products`).send({ sku: 'STAFF-1', name: 'No brand' });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('BRAND_REQUIRED');
      expect((await ops.post(`${FF}/products`).send({ sku: `STAFF-${Date.now()}`, name: 'For brand', brandId: brand.id })).status).toBe(201);
      expect((await (await t.as('hero1')).get(`${FF}/products`)).status).toBe(403);
    });
  });

  describe('inbound → receive → put-away', () => {
    let product: Awaited<ReturnType<typeof createProduct>>;
    let inboundId: string;

    it('brand announces a shipment; only its own products are accepted', async () => {
      product = await createProduct(brand.owner);
      const foreign = await createProduct(other.owner);
      const bad = await brand.owner.post(`${FF}/inbounds`).send({ warehouseId: wh.id, items: [{ productId: foreign.id, qty: 5 }] });
      expect(bad.status).toBe(422);
      expect(bad.body.code).toBe('UNKNOWN_PRODUCT');
      expect((await brand.owner.post(`${FF}/inbounds`).send({ warehouseId: wh.id, items: [] })).status).toBe(400);
      expect((await brand.owner.post(`${FF}/inbounds`).send({ warehouseId: wh.id, expectedDate: '2020-01-01', items: [{ productId: product.id, qty: 1 }] })).status).toBe(422);
      const res = await brand.owner.post(`${FF}/inbounds`).send({ warehouseId: wh.id, reference: 'DN-1001', items: [{ productId: product.id, qty: 100 }] });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'ANNOUNCED', expectedUnits: 100, receivedUnits: 0, brand: { id: brand.id }, warehouse: { id: wh.id } });
      expect(res.body.code).toMatch(/^INB-\d+/);
      expect(res.body.items).toEqual([expect.objectContaining({ productId: product.id, expectedQty: 100, receivedQty: 0 })]);
      inboundId = res.body.id;
      expect((await other.owner.get(`${FF}/inbounds/${inboundId}`)).status).toBe(404);
      expect((await brand.owner.post(`${FF}/inbounds/${inboundId}/receive`).send({ lines: [] })).status).toBe(403);
    });

    it('the warehouse counts in sellable and damaged units, in two passes', async () => {
      const hub = await t.as('hub');
      const first = await hub.post(`${FF}/inbounds/${inboundId}/receive`).send({ lines: [{ productId: product.id, receivedQty: 60, damagedQty: 2 }] });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ status: 'RECEIVING', receivedUnits: 60, damagedUnits: 2 });
      expect(await stockOf(t, product.id)).toMatchObject({ available: 0, receiving: 60, damaged: 2, onHand: 60 });
      expect(await chargesOf(t, brand.id)).toHaveLength(0);
      // cannot cancel once counting started
      expect((await brand.owner.post(`${FF}/inbounds/${inboundId}/cancel`).send({})).status).toBe(409);

      const w0 = await wallet(t, brand.id);
      const second = await hub.post(`${FF}/inbounds/${inboundId}/receive`).send({ lines: [{ productId: product.id, receivedQty: 35 }], complete: true });
      expect(second.body).toMatchObject({ status: 'RECEIVED', receivedUnits: 95, damagedUnits: 2 });
      expect(second.body.items[0]).toMatchObject({ expectedQty: 100, receivedQty: 95, damagedQty: 2 });

      // inbound handling: 97 units counted × rate, + VAT, once
      const { inboundPerUnitCents } = await expansionSettings(t);
      const fee = await withVat(t, brand.id, 97 * inboundPerUnitCents);
      const charges = await chargesOf(t, brand.id);
      expect(charges).toHaveLength(1);
      expect(charges[0]).toMatchObject({ type: 'INBOUND', units: 97, feeCents: fee.feeCents, vatCents: fee.vatCents, totalCents: fee.totalCents, reference: `fulfilment:inbound:${inboundId}` });
      expect(w0 - (await wallet(t, brand.id))).toBe(fee.totalCents);
      await assertBalanced(t);

      const closed = await hub.post(`${FF}/inbounds/${inboundId}/receive`).send({ lines: [{ productId: product.id, receivedQty: 1 }], complete: true });
      expect(closed.status).toBe(409);
      expect(closed.body.code).toBe('INBOUND_CLOSED');
      expect(await chargesOf(t, brand.id)).toHaveLength(1);
    });

    it('put-away moves units from the dock into bins and makes them available', async () => {
      const hub = await t.as('hub');
      const queue = await hub.get(`${FF}/putaway?warehouseId=${wh.id}`);
      const line = queue.body.find((r: any) => r.productId === product.id);
      expect(line).toMatchObject({ qty: 95, sku: product.sku });
      expect(typeof line.suggestedBin).toBe('string');
      const tooMany = await hub.post(`${FF}/putaway`).send({ warehouseId: wh.id, productId: product.id, location: wh.bin(1), qty: 96 });
      expect(tooMany.status).toBe(422);
      expect(tooMany.body.code).toBe('INSUFFICIENT_STOCK');
      expect((await hub.post(`${FF}/putaway`).send({ warehouseId: wh.id, productId: product.id, location: 'DOCK', qty: 1 })).body.code).toBe('NOT_A_BIN');
      expect((await hub.post(`${FF}/putaway`).send({ warehouseId: wh.id, productId: product.id, location: 'NOPE-1', qty: 1 })).status).toBe(404);
      expect((await hub.post(`${FF}/putaway`).send({ warehouseId: wh.id, productId: product.id, location: wh.bin(1), qty: 70 })).status).toBe(200);
      const put = await hub.post(`${FF}/putaway`).send({ warehouseId: wh.id, productId: product.id, location: wh.bin(2).toLowerCase(), qty: 25 });
      expect(put.body.stock).toMatchObject({ available: 95, receiving: 0, damaged: 2 });
      expect((await brand.owner.post(`${FF}/putaway`).send({ warehouseId: wh.id, productId: product.id, location: wh.bin(1), qty: 1 })).status).toBe(403);

      const detail = await brand.owner.get(`${FF}/products/${product.id}`);
      expect(detail.body.stock).toMatchObject({ available: 95 });
      expect(detail.body.balances.filter((b: any) => b.kind === 'STORAGE').map((b: any) => [b.locationCode, b.onHand])).toEqual([[wh.bin(1), 70], [wh.bin(2), 25]]);
      const stock = await brand.owner.get(`${FF}/stock?productId=${product.id}`);
      expect(stock.body.data).toHaveLength(3); // two bins + quarantine
      expect((await other.owner.get(`${FF}/stock?productId=${product.id}`)).body.data).toHaveLength(0);
      // ledger == balances
      expect(await reconcile(t, product.id)).toMatchObject({ consistent: true, ledger: { onHand: 97, reserved: 0 } });
      const moves = await brand.owner.get(`${FF}/stock/movements?productId=${product.id}&pageSize=50`);
      expect(moves.body.data.map((m: any) => m.type).sort()).toEqual(['DAMAGED', 'PUT_AWAY', 'PUT_AWAY', 'PUT_AWAY', 'PUT_AWAY', 'RECEIVED', 'RECEIVED']);
    });

    it('cycle count adjusts with a reason and an audit entry; damage moves to quarantine', async () => {
      const hub = await t.as('hub');
      expect((await hub.post(`${FF}/stock/counts`).send({ warehouseId: wh.id, reason: 'BECAUSE', lines: [{ productId: product.id, location: wh.bin(1), countedQty: 1 }] })).status).toBe(400);
      expect((await brand.owner.post(`${FF}/stock/counts`).send({ warehouseId: wh.id, reason: 'CYCLE_COUNT', lines: [{ productId: product.id, location: wh.bin(1), countedQty: 1 }] })).status).toBe(403);
      const res = await hub.post(`${FF}/stock/counts`).send({
        warehouseId: wh.id, reason: 'CYCLE_COUNT', note: 'Weekly count aisle 1',
        lines: [{ productId: product.id, location: wh.bin(1), countedQty: 68 }, { productId: product.id, location: wh.bin(2), countedQty: 25 }, { productId: product.id, location: wh.bin(3), countedQty: 4 }],
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ adjusted: 2, netUnits: 2 });
      expect(res.body.lines.map((l: any) => l.diff)).toEqual([-2, 0, 4]);
      expect(await stockOf(t, product.id)).toMatchObject({ available: 97 });
      const adj = await t.db.select().from(whStockMovements).where(and(eq(whStockMovements.productId, product.id), eq(whStockMovements.type, 'ADJUSTED')));
      expect(adj.map((m) => m.onHandDelta).sort()).toEqual([-2, 4]);
      expect(adj[0]).toMatchObject({ reason: 'CYCLE_COUNT', note: 'Weekly count aisle 1', refType: 'COUNT' });
      const audits = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'stock.count'), eq(auditLogs.entityId, wh.id)));
      expect(audits.some((a) => JSON.stringify(a.after).includes(res.body.countId))).toBe(true);

      const dmg = await hub.post(`${FF}/stock/damage`).send({ warehouseId: wh.id, productId: product.id, location: wh.bin(3), qty: 4, note: 'Water leak' });
      expect(dmg.body.stock).toMatchObject({ available: 93, damaged: 6 });
      const over = await hub.post(`${FF}/stock/damage`).send({ warehouseId: wh.id, productId: product.id, location: wh.bin(3), qty: 1, note: 'Nothing left' });
      expect(over.status).toBe(422);
      expect(await reconcile(t, product.id)).toMatchObject({ consistent: true, minOnHand: 0 });
    });

    it('an announced shipment can be cancelled by the brand; unexpected products are recorded on receive', async () => {
      const a = await brand.owner.post(`${FF}/inbounds`).send({ warehouseId: wh.id, items: [{ productId: product.id, qty: 10 }] });
      expect((await other.owner.post(`${FF}/inbounds/${a.body.id}/cancel`).send({})).status).toBe(404);
      const c = await brand.owner.post(`${FF}/inbounds/${a.body.id}/cancel`).send({});
      expect(c.body.status).toBe('CANCELLED');
      const hub = await t.as('hub');
      expect((await hub.post(`${FF}/inbounds/${a.body.id}/receive`).send({ lines: [{ productId: product.id, receivedQty: 1 }] })).status).toBe(409);

      const extra = await createProduct(brand.owner);
      const b = await brand.owner.post(`${FF}/inbounds`).send({ warehouseId: wh.id, items: [{ productId: product.id, qty: 10 }] });
      const empty = await hub.post(`${FF}/inbounds/${b.body.id}/receive`).send({ lines: [], complete: true });
      expect(empty.body.code).toBe('NOTHING_RECEIVED');
      const rec = await hub.post(`${FF}/inbounds/${b.body.id}/receive`).send({ lines: [{ productId: extra.id, receivedQty: 3 }], complete: true });
      expect(rec.body.items.find((i: any) => i.productId === extra.id)).toMatchObject({ expectedQty: 0, receivedQty: 3 });
      const list = await brand.owner.get(`${FF}/inbounds?status=RECEIVED`);
      expect(list.body.data.map((r: any) => r.id)).toContain(b.body.id);
      expect((await other.owner.get(`${FF}/inbounds`)).body.data).toHaveLength(0);
    });
  });

  describe('storage fee', () => {
    it('charges each closed day once from the stock ledger', async () => {
      const b = await moneyBrand(t);
      const p = await createProduct(b.owner);
      await stockUp(t, b.owner, wh, p.id, 40, wh.bin(5));
      // the stock arrived three days ago
      await t.db.update(whStockMovements).set({ createdAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(whStockMovements.productId, p.id));
      const day = addDays(cairoToday(), -1);
      const fin = await t.as('finance');
      expect((await (await t.as('hub')).post(`${FF}/charges/run-storage`).send({ day })).status).toBe(403);
      expect((await fin.post(`${FF}/charges/run-storage`).send({ day: 'yesterday' })).status).toBe(400);
      const w0 = await wallet(t, b.id);
      const run = await fin.post(`${FF}/charges/run-storage`).send({ day });
      expect(run.status).toBe(200);
      expect(run.body.charged).toBeGreaterThanOrEqual(1);
      const { storagePerUnitDayCents } = await expansionSettings(t);
      const fee = await withVat(t, b.id, 40 * storagePerUnitDayCents);
      const storage = (await chargesOf(t, b.id)).filter((c) => c.type === 'STORAGE');
      expect(storage).toHaveLength(1);
      expect(storage[0]).toMatchObject({ day, units: 40, feeCents: fee.feeCents, totalCents: fee.totalCents, reference: `fulfilment:storage:${b.id}:${day}` });
      expect(w0 - (await wallet(t, b.id))).toBe(fee.totalCents);
      // again: nothing new
      await fin.post(`${FF}/charges/run-storage`).send({ day });
      expect((await chargesOf(t, b.id)).filter((c) => c.type === 'STORAGE')).toHaveLength(1);
      expect(w0 - (await wallet(t, b.id))).toBe(fee.totalCents);
      // today is never charged (the day is not closed)
      const today = await fin.post(`${FF}/charges/run-storage`).send({ day: cairoToday() });
      expect(today.body.charged).toBe(0);
      await assertBalanced(t);

      const mine = await b.owner.get(`${FF}/charges`);
      expect(mine.body.data.map((c: any) => c.type).sort()).toEqual(['INBOUND', 'STORAGE']);
      expect(mine.body.totals.STORAGE).toEqual({ totalCents: fee.totalCents, units: 40 });
      expect(mine.body.rates.storagePerUnitDayCents).toBe(storagePerUnitDayCents);
      expect((await other.owner.get(`${FF}/charges?brandId=${b.id}`)).body.data.every((c: any) => c.brandId === other.id)).toBe(true);
    });
  });
});
