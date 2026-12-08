/* eslint-disable no-console */
import type { INestApplicationContext } from '@nestjs/common';
import { and, eq, inArray, like } from 'drizzle-orm';
import { ROLE_PERMISSIONS, type UserRole } from '@goturtle/shared';
import type { Db } from '../client';
import { brands, hubs, lhManifests, users, whProducts } from '../schema';
import { DB } from '../../core/database.module';
import { addDays } from '../../modules/orders/ops-kit';
import { cairoToday } from '../helpers';
import type { Principal } from '../../common/principal';
import { SYSTEM_ACTOR } from '../../common/actor';
import { OrdersService } from '../../modules/orders/orders.service';
import { OrderWorkflowService } from '../../modules/orders/order-workflow.service';
import { CatalogService } from '../../modules/fulfillment/catalog.service';
import { InboundService } from '../../modules/fulfillment/inbound.service';
import { FulfillmentOrdersService } from '../../modules/fulfillment/fulfillment-orders.service';
import { ChargesService } from '../../modules/fulfillment/charges.service';
import { IntercityService } from '../../modules/linehaul/intercity.service';
import { ManifestsService } from '../../modules/linehaul/manifests.service';

const META = { ip: '127.0.0.1', userAgent: 'expansion-demo' };
/** Every demo SKU starts with this (idempotency key). */
const SKU = 'NT-';

function principal(u: typeof users.$inferSelect, actorType: 'STAFF' | 'BRAND', hubId: string | null = null): Principal {
  return {
    kind: 'user', userId: u.id, name: u.name, role: u.role, actorType, brandId: u.brandId ?? null, courierId: null, hubId,
    permissions: ROLE_PERMISSIONS[u.role as UserRole],
  };
}

const PRODUCTS = [
  { sku: 'NT-TEE-BLK-M', name: 'Classic tee, black (M)', barcode: '6224000100011', weightGrams: 250, unitValueCents: 34_900, lowStockThreshold: 15, qty: 120, bin: 'A-01-01' },
  { sku: 'NT-TEE-WHT-M', name: 'Classic tee, white (M)', barcode: '6224000100028', weightGrams: 250, unitValueCents: 34_900, lowStockThreshold: 15, qty: 90, bin: 'A-01-02' },
  { sku: 'NT-HOOD-OLV-L', name: 'Hoodie, olive (L)', barcode: '6224000100035', weightGrams: 650, unitValueCents: 89_900, lowStockThreshold: 10, qty: 40, bin: 'A-01-03' },
  { sku: 'NT-JEAN-IND-32', name: 'Straight jeans, indigo (32)', barcode: '6224000100042', weightGrams: 700, unitValueCents: 99_900, lowStockThreshold: 8, qty: 30, bin: 'A-02-01' },
  { sku: 'NT-CAP-SND', name: 'Cotton cap, sand', barcode: '6224000100059', weightGrams: 120, unitValueCents: 19_900, lowStockThreshold: 12, qty: 14, bin: 'A-02-02' },
  { sku: 'NT-SCRF-GRN', name: 'Linen scarf, turtle green', barcode: '6224000100066', weightGrams: 150, unitValueCents: 24_900, lowStockThreshold: 5, qty: 0, bin: 'A-02-03' },
];

const RECIPIENTS = [
  { name: 'Mariam Tarek', phone: '01001234561', line: '18 Abbas El Akkad St, Nasr City', building: '18' },
  { name: 'Omar Fathy', phone: '01001234562', line: '7 Korba St, Heliopolis', building: '7' },
  { name: 'Salma Hegazy', phone: '01001234563', line: '22 Fawzy Moaz St, Smouha, Alexandria', building: '22' },
  { name: 'Youssef Nabil', phone: '01001234564', line: '5 Gleem St, Roushdy, Alexandria', building: '5' },
  { name: 'Nour El Din', phone: '01001234565', line: '90 Street, Fifth Settlement, New Cairo', building: '14' },
  { name: 'Hana Sherif', phone: '01001234566', line: 'Miami, Asafra, Alexandria', building: '31' },
];

/**
 * v1.2 expansion demo: Alexandria and the Cairo ↔ Alexandria lanes, a fulfilment warehouse in
 * the Nasr City hub with Nile Threads' catalogue (stock, an announced inbound, low stock, an
 * out-of-stock SKU), fulfilment orders in every stage (two of them to Alexandria), storage fees,
 * and transfer manifests: one completed, one on the road and one being loaded.
 * Everything goes through the real services. Idempotent: the network part always runs (it only
 * adds what is missing); the rest is skipped once the demo SKUs exist.
 */
export async function seedExpansionDemo(app: INestApplicationContext): Promise<void> {
  const db = app.get<Db>(DB);
  const intercity = app.get(IntercityService);
  const net = await intercity.seedAlexandria();
  if (net.created.length) console.log(`✔ Alexandria network: ${net.created.length} items`);

  const [nile] = await db.select().from(brands).where(eq(brands.code, 'NILE')).limit(1);
  if (!nile) return;
  const [done] = await db.select({ id: whProducts.id }).from(whProducts).where(and(eq(whProducts.brandId, nile.id), like(whProducts.sku, `${SKU}%`))).limit(1);
  if (done) {
    console.log('• expansion demo already seeded — skipping');
    return;
  }

  const catalog = app.get(CatalogService);
  const inbound = app.get(InboundService);
  const fulfil = app.get(FulfillmentOrdersService);
  const manifests = app.get(ManifestsService);
  const workflow = app.get(OrderWorkflowService);
  const userByPhone = async (phone: string) => (await db.select().from(users).where(eq(users.phone, phone)).limit(1))[0];
  const [opsUser, hubUser, nileOwner] = [await userByPhone('+201000000001'), await userByPhone('+201000000003'), await userByPhone('+201110000011')];
  if (!opsUser || !hubUser || !nileOwner) return;
  const hubRows = await db.select().from(hubs).where(inArray(hubs.code, ['HUB-NSR', 'HUB-ALX', 'HUB-GIZ']));
  const hubId = (code: string) => hubRows.find((h) => h.code === code)!.id;
  const staff = principal(opsUser, 'STAFF');
  const floor = principal(hubUser, 'STAFF', hubId('HUB-NSR'));
  const alexFloor = principal(opsUser, 'STAFF');
  const brand = principal(nileOwner, 'BRAND');

  // ---------------------------------------------------------------- warehouse
  const warehouse = await catalog.createWarehouse({ hubId: hubId('HUB-NSR') }, null);
  await catalog.generateLocations(warehouse.id, { zone: 'A', aisles: 2, binsPerAisle: 6 }, staff, META);
  await catalog.generateLocations(warehouse.id, { zone: 'B', aisles: 1, binsPerAisle: 6 }, staff, META);

  // ---------------------------------------------------------------- catalogue + stock
  const ids = new Map<string, string>();
  for (const p of PRODUCTS) {
    const { qty: _q, bin: _b, ...dto } = p;
    const created = await catalog.createProduct(dto, brand, META);
    ids.set(p.sku, created.id);
  }
  const stocked = PRODUCTS.filter((p) => p.qty > 0);
  const first = await inbound.create({ warehouseId: warehouse.id, reference: 'NT-DN-1042', expectedDate: cairoToday(), items: stocked.map((p) => ({ productId: ids.get(p.sku)!, qty: p.qty + (p.sku === 'NT-HOOD-OLV-L' ? 2 : 0) })) }, brand, META);
  await inbound.receive(first.id, {
    lines: stocked.map((p) => ({ productId: ids.get(p.sku)!, receivedQty: p.qty, damagedQty: p.sku === 'NT-HOOD-OLV-L' ? 2 : 0 })),
    complete: true, note: 'Two hoodies with torn packaging',
  }, floor, META);
  for (const p of stocked) await inbound.putAway({ warehouseId: warehouse.id, productId: ids.get(p.sku)!, location: p.bin, qty: p.qty }, floor, META);
  // the next shipment is on its way (and one counted in but still on the dock)
  await inbound.create({ warehouseId: warehouse.id, reference: 'NT-DN-1057', expectedDate: addDays(cairoToday(), 2), notes: 'Winter restock', items: [
    { productId: ids.get('NT-SCRF-GRN')!, qty: 60 }, { productId: ids.get('NT-CAP-SND')!, qty: 40 },
  ] }, brand, META);
  const partial = await inbound.create({ warehouseId: warehouse.id, reference: 'NT-DN-1050', items: [{ productId: ids.get('NT-TEE-BLK-M')!, qty: 24 }] }, brand, META);
  await inbound.receive(partial.id, { lines: [{ productId: ids.get('NT-TEE-BLK-M')!, receivedQty: 24 }], complete: true }, floor, META);
  // storage for yesterday (idempotent per brand and day)
  await app.get(ChargesService).chargeStorageFor(addDays(cairoToday(), -1));

  // ---------------------------------------------------------------- fulfilment orders
  const fo = async (n: number, items: Array<{ sku: string; qty: number }>, cod: number) => {
    const r = RECIPIENTS[n];
    return fulfil.create({
      brandReference: `NT-WEB-${3100 + n}`, recipient: { name: r.name, phone: r.phone }, address: { line: r.line, building: r.building },
      codAmountCents: cod, items: items.map((i) => ({ productId: ids.get(i.sku)!, qty: i.qty })),
    }, brand, META);
  };
  const handedA = await fo(0, [{ sku: 'NT-TEE-BLK-M', qty: 2 }, { sku: 'NT-CAP-SND', qty: 1 }], 89_700);
  const handedB = await fo(2, [{ sku: 'NT-HOOD-OLV-L', qty: 1 }], 89_900); // Alexandria
  const handedC = await fo(3, [{ sku: 'NT-JEAN-IND-32', qty: 1 }, { sku: 'NT-TEE-WHT-M', qty: 1 }], 134_800); // Alexandria
  const picked = await fo(1, [{ sku: 'NT-TEE-WHT-M', qty: 3 }], 104_700);
  await fo(4, [{ sku: 'NT-JEAN-IND-32', qty: 2 }], 199_800);
  await fo(5, [{ sku: 'NT-CAP-SND', qty: 2 }, { sku: 'NT-TEE-BLK-M', qty: 1 }], 74_700);
  for (const o of [handedA, handedB, handedC]) {
    await fulfil.pick(o.id, {}, floor, META);
    await fulfil.pack(o.id, {}, floor, META);
  }
  await fulfil.pick(picked.id, {}, floor, META);

  // ---------------------------------------------------------------- line-haul
  const delivered = async (foId: string) => (await fulfil.detail(foId, staff)).order!.trackingNumber as string;
  // more Alexandria parcels from the brands' own pickups, received at Nasr City
  const ordersSvc = app.get(OrdersService);
  const alexParcels: string[] = [];
  for (const [i, line] of ['Stanley Bridge, Roushdy, Alexandria', 'Sidi Gaber, Smouha, Alexandria', 'Raml Station, Mansheya, Alexandria', 'Montaza, Miami, Alexandria', 'Bitash, Agami, Alexandria'].entries()) {
    const created = await ordersSvc.create({
      brandId: nile.id, brandReference: `NILE-ALX-${i + 1}`, source: 'PORTAL', type: 'DELIVERY', serviceLevel: 'STANDARD',
      recipient: { name: ['Karim Said', 'Dina Mostafa', 'Ahmed Lotfy', 'Rana Ezzat', 'Tamer Wahba'][i], phone: `+2010123457${i}0` },
      address: { line, building: String(10 + i) }, package: { description: 'Clothing', itemsCount: 1 + (i % 2), weightGrams: 800 },
      paymentMethod: 'COD', codAmountCents: 45_000 + i * 15_000, feesPaidBy: 'BRAND', pickupLocationId: null, deliveryOtpRequired: false,
    }, { actorType: 'BRAND', actorId: nileOwner.id, name: nileOwner.name, brandId: nile.id });
    await workflow.transition(created.id, 'RECEIVED_AT_HUB', SYSTEM_ACTOR, { hubId: hubId('HUB-NSR') });
    alexParcels.push(created.trackingNumber);
  }

  // yesterday's truck: completed with one parcel missing
  const done1 = await manifests.create({ destHubId: hubId('HUB-ALX'), vehicleType: 'TRUCK', vehiclePlate: 'ن ق ط 4821', driverName: 'Saber Mahmoud', driverPhone: '01098765432' }, floor, META);
  for (const tn of alexParcels.slice(0, 3)) await manifests.scanIntoBag(done1.id, { code: tn }, floor, META);
  await manifests.dispatch(done1.id, {}, floor, META);
  await manifests.receiveScan(done1.id, { code: (await manifests.detail(done1.id)).bags[0].code }, alexFloor, META);
  await manifests.receiveScan(done1.id, { code: alexParcels[0] }, alexFloor, META);
  await manifests.receiveScan(done1.id, { code: alexParcels[1] }, alexFloor, META);
  await manifests.complete(done1.id, alexFloor, META);
  // today's truck: on the road with the packed fulfilment parcels
  const road = await manifests.create({ destHubId: hubId('HUB-ALX'), vehicleType: 'VAN', vehiclePlate: 'س ب ع 7310', driverName: 'Hamdy Farouk', driverPhone: '01123456780' }, floor, META);
  await manifests.scanIntoBag(road.id, { code: await delivered(handedB.id) }, floor, META);
  await manifests.scanIntoBag(road.id, { code: await delivered(handedC.id) }, floor, META);
  await manifests.scanIntoBag(road.id, { code: alexParcels[3] }, floor, META);
  const bags = (await manifests.detail(road.id)).bags;
  await manifests.sealBag(road.id, bags[0].id, { sealNumber: 'S-104233' }, floor, META);
  await manifests.dispatch(road.id, {}, floor, META);
  // tomorrow's truck: being loaded, plus a Cairo transfer to the Giza hub
  const loading = await manifests.create({ destHubId: hubId('HUB-ALX'), vehicleType: 'TRUCK' }, floor, META);
  await manifests.scanIntoBag(loading.id, { code: alexParcels[4] }, floor, META);
  await manifests.create({ destHubId: hubId('HUB-GIZ'), vehicleType: 'VAN', notes: 'Afternoon shuttle' }, floor, META);

  const manifestCount = (await db.select({ id: lhManifests.id }).from(lhManifests)).length;
  console.log(`✔ expansion demo: warehouse ${warehouse.code}, ${PRODUCTS.length} products, 6 fulfilment orders, ${alexParcels.length} Alexandria parcels, ${manifestCount} transfer manifests`);
}
