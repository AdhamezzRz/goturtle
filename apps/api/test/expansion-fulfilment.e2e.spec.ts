import { and, eq } from 'drizzle-orm';
import { auditLogs, brandLocations, orderEvents, orders, whOrders } from '../src/db/schema';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { assertBalanced, moneyBrand, wallet } from './money-factories';
import { chargesOf, createProduct, expansionSettings, FF, fulfilmentBody, reconcile, stockOf, stockUp, testWarehouse, withVat } from './expansion-factories';

describe('Fulfilment — orders: reserve, pick, pack, hand-off, returns (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof moneyBrand>>;
  let other: Awaited<ReturnType<typeof moneyBrand>>;
  let wh: Awaited<ReturnType<typeof testWarehouse>>;
  let tee: Awaited<ReturnType<typeof createProduct>>;
  let cap: Awaited<ReturnType<typeof createProduct>>;

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await moneyBrand(t);
    other = await moneyBrand(t);
    wh = await testWarehouse(t);
    tee = await createProduct(brand.owner, { name: 'Tee', barcode: `622${Date.now()}`, weightGrams: 300, unitValueCents: 30_000, lowStockThreshold: 10 });
    cap = await createProduct(brand.owner, { name: 'Cap', weightGrams: 150, unitValueCents: 12_000 });
    await stockUp(t, brand.owner, wh, tee.id, 12, wh.bin(4)); // farther on the pick path
    await stockUp(t, brand.owner, wh, tee.id, 5, wh.bin(1)); // first on the pick path
    await stockUp(t, brand.owner, wh, cap.id, 20, wh.bin(2));
  });
  afterAll(() => t.close());

  let orderId: string;

  it('validates the request like a normal order before touching stock', async () => {
    const noItems = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([]));
    expect(noItems.status).toBe(400);
    const badPhone = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: tee.id, qty: 1 }], { recipient: { name: 'X Y', phone: '123' } }));
    expect(badPhone.status).toBe(400);
    expect(badPhone.body.code).toBe('INVALID_PHONE');
    const noZone = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: tee.id, qty: 1 }], { address: { line: 'Somewhere far away 99' } }));
    expect(noZone.body.code).toBe('ZONE_NOT_DETECTED');
    const foreign = await createProduct(other.owner);
    const notMine = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: foreign.id, qty: 1 }]));
    expect(notMine.status).toBe(422);
    expect(notMine.body.code).toBe('UNKNOWN_PRODUCT');
    const tooMany = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: tee.id, qty: 18 }]));
    expect(tooMany.status).toBe(422);
    expect(tooMany.body).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { sku: tee.sku, requested: 18, available: 17 } });
    expect(await stockOf(t, tee.id)).toMatchObject({ available: 17, reserved: 0 });
    expect(await t.db.select().from(whOrders).where(eq(whOrders.brandId, brand.id))).toHaveLength(0);
  });

  it('reserves stock bin by bin in pick-path order', async () => {
    const res = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: tee.id, qty: 4 }, { sku: tee.sku.toLowerCase(), qty: 3 }, { productId: cap.id, qty: 2 }], { brandReference: 'WEB-5001', notes: 'Call first' }));
    expect(res.status).toBe(201);
    orderId = res.body.id;
    expect(res.body).toMatchObject({ status: 'RESERVED', unitsCount: 9, weightGrams: 7 * 300 + 2 * 150, brandReference: 'WEB-5001', warehouse: { id: wh.id }, order: null });
    expect(res.body.code).toMatch(/^FO-\d+/);
    expect(res.body.items.map((i: any) => [i.sku, i.qty]).sort()).toEqual([[cap.sku, 2], [tee.sku, 7]].sort());
    // tee: 5 from the first bin, 2 from the far one; pick list sorted by bin
    expect(res.body.pickList.map((l: any) => [l.bin, l.sku, l.qty])).toEqual([[wh.bin(1), tee.sku, 5], [wh.bin(2), cap.sku, 2], [wh.bin(4), tee.sku, 2]]);
    expect(await stockOf(t, tee.id)).toMatchObject({ available: 10, reserved: 7, onHand: 17 });
    expect(await stockOf(t, cap.id)).toMatchObject({ available: 18, reserved: 2 });
    // the brand got a pickup location at the warehouse hub
    const [loc] = await t.db.select().from(brandLocations).where(and(eq(brandLocations.brandId, brand.id), eq(brandLocations.name, `GoTurtle ${wh.code}`)));
    expect(loc).toBeTruthy();

    const dup = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: cap.id, qty: 1 }], { brandReference: 'WEB-5001' }));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_REFERENCE');
    expect(await stockOf(t, cap.id)).toMatchObject({ available: 18, reserved: 2 });

    // reserved units cannot be counted away or marked damaged
    const hub = await t.as('hub');
    const count = await hub.post(`${FF}/stock/counts`).send({ warehouseId: wh.id, reason: 'CYCLE_COUNT', lines: [{ productId: tee.id, location: wh.bin(1), countedQty: 3 }] });
    expect(count.status).toBe(409);
    expect(count.body.code).toBe('COUNT_BELOW_RESERVED');
    expect((await hub.post(`${FF}/stock/damage`).send({ warehouseId: wh.id, productId: tee.id, location: wh.bin(1), qty: 1, note: 'Torn' })).status).toBe(422);
  });

  it('scopes fulfilment orders to the brand and the floor actions to staff', async () => {
    expect((await other.owner.get(`${FF}/orders/${orderId}`)).status).toBe(404);
    expect((await other.owner.post(`${FF}/orders/${orderId}/cancel`).send({})).status).toBe(404);
    expect((await other.owner.get(`${FF}/orders`)).body.data).toHaveLength(0);
    expect((await brand.owner.post(`${FF}/orders/${orderId}/pick`).send({})).status).toBe(403);
    expect((await brand.owner.post(`${FF}/orders/${orderId}/pack`).send({})).status).toBe(403);
    const list = await brand.owner.get(`${FF}/orders?status=RESERVED`);
    expect(list.body.data.map((r: any) => r.id)).toEqual([orderId]);
    expect(list.body.counts).toEqual({ RESERVED: 1 });
    const ov = await brand.owner.get(`${FF}/overview`);
    expect(ov.body).toMatchObject({ products: 2, units: { available: 28, reserved: 9 }, orders: { RESERVED: 1 }, lowStock: 1 });
    expect(ov.body.floor).toBeUndefined();
    expect((await (await t.as('hub')).get(`${FF}/overview?warehouseId=${wh.id}`)).body.floor).toMatchObject({ putAwayUnits: expect.any(Number) });
  });

  it('picks in two passes: units leave the bins for the packing bench', async () => {
    const hub = await t.as('hub');
    const detail = await hub.get(`${FF}/orders/${orderId}`);
    const first = detail.body.pickList[0];
    const tooMany = await hub.post(`${FF}/orders/${orderId}/pick`).send({ lines: [{ allocationId: first.id, qty: 6 }] });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.code).toBe('PICK_TOO_MANY');
    const notPicked = await hub.post(`${FF}/orders/${orderId}/pack`).send({});
    expect(notPicked.status).toBe(409);
    const part = await hub.post(`${FF}/orders/${orderId}/pick`).send({ lines: [{ allocationId: first.id, qty: 3 }] });
    expect(part.body.status).toBe('PICKING');
    expect(await stockOf(t, tee.id)).toMatchObject({ available: 10, reserved: 4, packing: 3, onHand: 17 });
    // the brand can no longer cancel
    const cancel = await brand.owner.post(`${FF}/orders/${orderId}/cancel`).send({});
    expect(cancel.status).toBe(409);
    expect(cancel.body.code).toBe('NOT_CANCELLABLE');
    const rest = await hub.post(`${FF}/orders/${orderId}/pick`).send({});
    expect(rest.body.status).toBe('PICKED');
    expect(rest.body.pickList.every((l: any) => l.pickedQty === l.qty)).toBe(true);
    expect(await stockOf(t, tee.id)).toMatchObject({ available: 10, reserved: 0, packing: 7 });
    expect((await hub.post(`${FF}/orders/${orderId}/pick`).send({})).status).toBe(409);
  });

  let deliveryOrderId: string;

  it('pack checks the scans, creates the delivery order at the hub and charges pick & pack once', async () => {
    const hub = await t.as('hub');
    const wrong = await hub.post(`${FF}/orders/${orderId}/pack`).send({ scans: [{ code: tee.sku, qty: 7 }, { code: cap.sku, qty: 1 }] });
    expect(wrong.status).toBe(422);
    expect(wrong.body).toMatchObject({ code: 'PACK_MISMATCH', details: { lines: [{ sku: cap.sku, expected: 2, scanned: 1 }] } });
    expect((await hub.post(`${FF}/orders/${orderId}/pack`).send({ scans: [{ code: 'NOT-ON-ORDER', qty: 1 }] })).body.code).toBe('PACK_MISMATCH');

    const w0 = await wallet(t, brand.id);
    const [{ barcode }] = (await brand.owner.get(`${FF}/products/${tee.id}`)).body ? [(await brand.owner.get(`${FF}/products/${tee.id}`)).body] : [{ barcode: null }];
    const res = await hub.post(`${FF}/orders/${orderId}/pack`).send({ scans: [{ code: barcode, qty: 4 }, { code: tee.sku, qty: 3 }, { code: cap.sku, qty: 2 }], weightGrams: 2600 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'HANDED_OFF', weightGrams: 2600, order: { status: 'RECEIVED_AT_HUB' } });
    expect(res.body.trackingNumber).toBe(res.body.order.trackingNumber);
    deliveryOrderId = res.body.order.id;

    const [order] = await t.db.select().from(orders).where(eq(orders.id, deliveryOrderId));
    expect(order).toMatchObject({
      brandId: brand.id, status: 'RECEIVED_AT_HUB', hubId: wh.hubId, brandReference: 'WEB-5001', codAmountCents: 60_000, weightGrams: 2600, itemsCount: 9,
      declaredValueCents: 7 * 30_000 + 2 * 12_000, notes: 'Call first',
    });
    expect(order.tags).toContain('FULFILMENT');
    expect(order.metadata).toMatchObject({ fulfillmentOrderId: orderId });
    expect(order.packageDescription).toContain('7 × Tee');
    const events = await t.db.select().from(orderEvents).where(eq(orderEvents.orderId, deliveryOrderId));
    expect(events.map((e) => e.status)).toEqual(expect.arrayContaining(['CREATED', 'RECEIVED_AT_HUB']));

    // stock left the building
    expect(await stockOf(t, tee.id)).toMatchObject({ available: 10, reserved: 0, packing: 0, onHand: 10 });
    expect(await reconcile(t, tee.id)).toMatchObject({ consistent: true, ledger: { onHand: 10, reserved: 0 } });
    expect(await reconcile(t, cap.id)).toMatchObject({ consistent: true, ledger: { onHand: 18, reserved: 0 } });

    // pick & pack fee: per order + per unit, + VAT
    const rates = await expansionSettings(t);
    const fee = await withVat(t, brand.id, rates.pickPackPerOrderCents + 9 * rates.pickPackPerItemCents);
    const pp = (await chargesOf(t, brand.id)).filter((c) => c.type === 'PICK_PACK');
    expect(pp).toHaveLength(1);
    expect(pp[0]).toMatchObject({ units: 9, feeCents: fee.feeCents, vatCents: fee.vatCents, totalCents: fee.totalCents, reference: `fulfilment:pickpack:${orderId}` });
    expect(w0 - (await wallet(t, brand.id))).toBe(fee.totalCents);
    await assertBalanced(t);

    const again = await hub.post(`${FF}/orders/${orderId}/pack`).send({});
    expect(again.status).toBe(409);
    expect((await chargesOf(t, brand.id)).filter((c) => c.type === 'PICK_PACK')).toHaveLength(1);
    expect(await t.db.select().from(orders).where(and(eq(orders.brandId, brand.id), eq(orders.brandReference, 'WEB-5001')))).toHaveLength(1);
    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'fulfilment.pack'), eq(auditLogs.entityId, orderId)));
    expect(audit).toBeTruthy();
    // the brand sees the parcel like any other order
    const mine = await brand.owner.get(`/api/v1/orders/${deliveryOrderId}`);
    expect(mine.status).toBe(200);
  });

  it('a returned parcel goes back to stock or to damaged, and closes the delivery order', async () => {
    const hub = await t.as('hub');
    const early = await hub.post(`${FF}/orders/${orderId}/return`).send({ lines: [{ productId: tee.id, restockQty: 7 }] });
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('ORDER_NOT_RETURNING');
    await t.db.update(orders).set({ status: 'RETURN_PENDING' }).where(eq(orders.id, deliveryOrderId));
    expect((await brand.owner.post(`${FF}/orders/${orderId}/return`).send({ lines: [{ productId: tee.id, restockQty: 7 }] })).status).toBe(403);
    const tooMany = await hub.post(`${FF}/orders/${orderId}/return`).send({ lines: [{ productId: tee.id, restockQty: 7, damagedQty: 1 }] });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.code).toBe('RETURN_TOO_MANY');
    const res = await hub.post(`${FF}/orders/${orderId}/return`).send({ lines: [{ productId: tee.id, restockQty: 6, damagedQty: 1 }, { productId: cap.id, restockQty: 2 }], note: 'Customer refused' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'RETURNED', order: { status: 'RETURNED' } });
    expect(res.body.items.find((i: any) => i.productId === tee.id)).toMatchObject({ restockedQty: 6, damagedQty: 1 });
    expect(await stockOf(t, tee.id)).toMatchObject({ available: 10, receiving: 6, damaged: 1, onHand: 16 });
    // back on the put-away queue
    const queue = await hub.get(`${FF}/putaway?warehouseId=${wh.id}`);
    expect(queue.body.find((r: any) => r.productId === tee.id)).toMatchObject({ qty: 6, suggestedBin: wh.bin(4) });
    expect((await hub.post(`${FF}/orders/${orderId}/return`).send({ lines: [{ productId: tee.id, restockQty: 1 }] })).status).toBe(409);
    expect(await reconcile(t, tee.id)).toMatchObject({ consistent: true });
    await assertBalanced(t);
  });

  it('cancelling releases the reservation; staff can cancel after picking and units go back to their bins', async () => {
    const hub = await t.as('hub');
    const a = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: cap.id, qty: 5 }]));
    expect(await stockOf(t, cap.id)).toMatchObject({ available: 13, reserved: 5 });
    const c = await brand.owner.post(`${FF}/orders/${a.body.id}/cancel`).send({ reason: 'Customer changed their mind' });
    expect(c.body.status).toBe('CANCELLED');
    expect(await stockOf(t, cap.id)).toMatchObject({ available: 18, reserved: 0 });
    expect((await brand.owner.post(`${FF}/orders/${a.body.id}/cancel`).send({})).status).toBe(409);
    expect((await hub.post(`${FF}/orders/${a.body.id}/pick`).send({})).status).toBe(409);

    const b = await brand.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: cap.id, qty: 4 }]));
    await hub.post(`${FF}/orders/${b.body.id}/pick`).send({});
    expect(await stockOf(t, cap.id)).toMatchObject({ available: 14, packing: 4 });
    const ops = await t.as('ops');
    expect((await ops.post(`${FF}/orders/${b.body.id}/cancel`).send({})).body.status).toBe('CANCELLED');
    expect(await stockOf(t, cap.id)).toMatchObject({ available: 18, reserved: 0, packing: 0 });
    expect(await reconcile(t, cap.id)).toMatchObject({ consistent: true, ledger: { onHand: 20, reserved: 0 } });
    // no pick & pack fee for cancelled orders
    expect((await chargesOf(t, brand.id)).filter((x) => x.type === 'PICK_PACK')).toHaveLength(1);
  });

  it('never oversells under concurrency: parallel orders for the last units', async () => {
    const b = await moneyBrand(t);
    const p = await createProduct(b.owner, { name: 'Limited drop' });
    await stockUp(t, b.owner, wh, p.id, 6, wh.bin(5));
    await stockUp(t, b.owner, wh, p.id, 4, wh.bin(6));
    const results = await Promise.all(Array.from({ length: 8 }, () => b.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: p.id, qty: 3 }]))));
    const ok = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status !== 201);
    expect(ok).toHaveLength(3);
    expect(refused.every((r) => r.status === 422 && r.body.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(await stockOf(t, p.id)).toMatchObject({ available: 1, reserved: 9, onHand: 10 });
    const rec = await reconcile(t, p.id);
    expect(rec).toMatchObject({ consistent: true, ledger: { onHand: 10, reserved: 9 } });
    expect(rec.minOnHand).toBeGreaterThanOrEqual(0);

    // picking and cancelling in parallel keep the books straight too
    const hub = await t.as('hub');
    const mixed = await Promise.all([
      hub.post(`${FF}/orders/${ok[0].body.id}/pick`).send({}),
      b.owner.post(`${FF}/orders/${ok[1].body.id}/cancel`).send({}),
      hub.post(`${FF}/orders/${ok[2].body.id}/pick`).send({}),
      b.owner.post(`${FF}/orders`).send(fulfilmentBody([{ productId: p.id, qty: 1 }])),
    ]);
    expect(mixed.map((r) => r.status)).toEqual([200, 200, 200, 201]);
    const s = await stockOf(t, p.id);
    expect(s).toMatchObject({ packing: 6, onHand: 10 });
    expect(s.available + s.reserved).toBe(4);
    expect(await reconcile(t, p.id)).toMatchObject({ consistent: true, ledger: { onHand: 10 } });
  });
});
