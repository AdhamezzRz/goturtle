import { MappingError, withDefaultSettings } from '../src/modules/integrations/connectors';
import {
  CUSTOM_LIMITS, MappingConfigError, PathError, autoExternalId, classifyCustom, emptyMapping, extractOrders, formatPath, listPaths, mapCustomOrder,
  normalizeValue, parseLooseNumber, parseMapping, parsePath, readPath, scalar, type CustomMapping,
} from '../src/modules/integrations/custom/custom-mapping';
import { CUSTOM_PRESETS, normalizeKey, suggestMapping } from '../src/modules/integrations/custom/custom-suggest';
import { verifyCustomRequest } from '../src/modules/integrations/custom/custom.service';
import { hexHmac } from '../src/modules/integrations/marketplaces';
import { base64Hmac } from '../src/modules/integrations/connectors';
import { signPayload } from '../src/modules/webhooks/signature';

const ctx = { brandId: 'b1', connectionId: 'c1', shopDomain: 'My site', settings: withDefaultSettings(null) };
const m = (over: Partial<CustomMapping>): CustomMapping => ({ ...emptyMapping(), ...over });
const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (err) {
    if (err instanceof MappingError) return err.code;
    throw err;
  }
  return null;
};

describe('Universal connector — path expressions', () => {
  it('parses dotted keys, list positions, quoted keys and Arabic keys', () => {
    expect(parsePath('customer.phone')).toEqual(['customer', 'phone']);
    expect(parsePath('items[0].name')).toEqual(['items', 0, 'name']);
    expect(parsePath('a[2][3].b')).toEqual(['a', 2, 3, 'b']);
    expect(parsePath('data["weird.key"].x')).toEqual(['data', 'weird.key', 'x']);
    expect(parsePath('["a \\"b\\" c"]')).toEqual(['a "b" c']);
    expect(parsePath('رقم الموبايل')).toEqual(['رقم الموبايل']);
    expect(parsePath('Your phone number?')).toEqual(['Your phone number?']);
    expect(parsePath('')).toEqual([]);
  });

  it('round-trips through formatPath', () => {
    for (const segs of [['a', 'b'], ['items', 0, 'name'], ['weird.key', 'x'], ['a "b"', 3], ['رقم الموبايل'], ['a[0]']]) {
      expect(parsePath(formatPath(segs))).toEqual(segs);
    }
  });

  it.each(['a..b', '.a', 'a.', 'a[', 'a[x]', 'a[-1]', 'a[1.5]', 'a]b', 'a["x"', 'a[0]b', 'a"b', 'a[9999999]'])('rejects malformed path %s', (p) => {
    expect(() => parsePath(p)).toThrow(PathError);
  });

  it.each(['__proto__', 'a.__proto__.b', 'constructor', 'a.constructor.prototype', 'x.prototype', '["__proto__"]', 'a["constructor"]'])('refuses prototype path %s', (p) => {
    expect(() => parsePath(p)).toThrow(PathError);
    expect(readPath({ a: { b: 1 }, x: {} }, p)).toBeUndefined();
  });

  it('bounds path length and depth', () => {
    expect(() => parsePath('a'.repeat(CUSTOM_LIMITS.maxPathLength + 1))).toThrow(PathError);
    expect(() => parsePath(Array.from({ length: CUSTOM_LIMITS.maxSegments + 1 }, () => 'a').join('.'))).toThrow(PathError);
    expect(parsePath(Array.from({ length: CUSTOM_LIMITS.maxSegments }, () => 'a').join('.'))).toHaveLength(CUSTOM_LIMITS.maxSegments);
  });

  it('reads only own properties and never throws', () => {
    const o = { a: { b: [{ c: 'x' }, 'y'], n: null }, list: [1, 2], '0': 'zero' };
    expect(readPath(o, 'a.b[0].c')).toBe('x');
    expect(readPath(o, 'a.b[1]')).toBe('y');
    expect(readPath(o, 'a.b[5]')).toBeUndefined();
    expect(readPath(o, 'a.n.deep')).toBeUndefined();
    expect(readPath(o, 'a.b.length')).toBeUndefined(); // not an own enumerable key we expose
    expect(readPath(o, 'toString')).toBeUndefined();
    expect(readPath(o, 'a.hasOwnProperty')).toBeUndefined();
    expect(readPath(o, 'list.map')).toBeUndefined();
    expect(readPath(o, '[0]')).toBe('zero'); // form-encoded bodies turn lists into numbered keys
    expect(readPath('text', 'length')).toBeUndefined();
    expect(readPath(null, 'a')).toBeUndefined();
    expect(readPath(o, 'a[')).toBeUndefined();
  });

  it('is not fooled by a payload that defines __proto__ as an own key', () => {
    const hostile = JSON.parse('{"__proto__": {"polluted": "yes"}, "constructor": {"prototype": {"x": 1}}, "name": "ok"}');
    expect(readPath(hostile, '__proto__.polluted')).toBeUndefined();
    expect(readPath(hostile, 'constructor.prototype.x')).toBeUndefined();
    expect(listPaths(hostile).map((p) => p.path)).toEqual(['name']);
    const mapping = suggestMapping(hostile).mapping;
    expect(JSON.stringify(mapping)).not.toContain('__proto__');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('Universal connector — transforms', () => {
  it.each([
    [1250.5, 1250.5], ['1250.50', 1250.5], ['1,250.50', 1250.5], ['EGP 1,250.50', 1250.5], ['1250 EGP', 1250], ['١٢٥٠٫٥٠ ج.م', 1250.5], ['١٬٢٥٠٫٥٠', 1250.5],
    ['1.250,50', 1250.5], ['1250,5', 1250.5], ['12,5', 12.5], ['1,250', 1250], ['1.250.000', 1250000], ['1 250,50', 1250.5], ['  450  ', 450], ['LE450', 450],
    ['0', 0], ['-50', -50], ['EGP -50', -50], ['٠', 0], ['3.5kg', 3.5],
  ])('parses the number in %p', (raw, expected) => expect(parseLooseNumber(raw)).toBe(expected));

  it.each(['', 'abc', '2 x 300', '12 شارع 9', '010-1234-5678', '1,25,0', '1.2.3', null, undefined, true, {}, [], NaN, Infinity, '9'.repeat(70)])('returns null for %p', (raw) => {
    expect(parseLooseNumber(raw)).toBeNull();
  });

  it('turns only scalars into text', () => {
    expect(scalar('  hi\u0000there\n ')).toBe('hi there');
    expect(scalar(12)).toBe('12');
    expect(scalar(true)).toBe('true');
    expect(scalar(null)).toBe('');
    expect(scalar({ a: 1 })).toBe('');
    expect(scalar([1])).toBe('');
    expect(scalar(() => 1)).toBe('');
    expect(scalar('x'.repeat(10_000))).toHaveLength(CUSTOM_LIMITS.maxStringLength);
  });

  it('normalises values for comparison (case, Arabic forms, punctuation, digits)', () => {
    expect(normalizeValue('Cash_On-Delivery')).toBe('cash on delivery');
    expect(normalizeValue('الدَّفع عند الإستلام')).toBe(normalizeValue('الدفع عند الاستلام'));
    expect(normalizeValue('مُلغى')).toBe(normalizeValue('ملغي'));
    expect(normalizeValue('order.cancelled')).toBe('order cancelled');
    expect(normalizeKey('Customer-Name')).toBe(normalizeKey('customer_name'));
    expect(normalizeKey('shippingAddress')).toBe(normalizeKey('shipping_address'));
    expect(normalizeKey('رقم المُوبايل')).toBe(normalizeKey('رقم الموبايل'));
  });
});

describe('Universal connector — mapping an order', () => {
  const flat: CustomMapping = m({
    fields: {
      externalId: { from: [['order_id']] },
      name: { from: [['name']] },
      phone: { from: [['phone']] },
      addressLine: { from: [['address']] },
      city: { from: [['area', 'city']] },
      amount: { from: [['total']] },
      description: { from: [['product']] },
      itemsCount: { from: [['qty']] },
      notes: { from: [['notes']] },
    },
  });
  const order = { order_id: 'F-1', name: ' منى   السيد ', phone: '٠١٠١٢٣٤٥٦٧٨', address: '12 شارع مكرم عبيد', area: 'مدينة نصر', city: 'القاهرة', total: '٤٥٠ ج.م', product: 'طقم كاسات', qty: '2', notes: 'اتصل قبل التوصيل' };

  it('maps a flat Arabic form post', () => {
    const out = mapCustomOrder(order, flat, ctx);
    expect(out).toMatchObject({
      brandId: 'b1', source: 'CUSTOM', brandReference: 'F-1', externalId: 'F-1', paymentMethod: 'COD', codAmountCents: 45_000, serviceLevel: 'STANDARD',
      recipient: { name: 'منى السيد', phone: '+201012345678', altPhone: null },
      address: { line: '12 شارع مكرم عبيد, مدينة نصر, القاهرة' },
      package: { description: 'طقم كاسات', itemsCount: 2, weightGrams: 1000, declaredValueCents: 45_000 },
      notes: 'اتصل قبل التوصيل', tags: ['custom'],
    });
    expect(out.metadata).toEqual({ integration: { provider: 'CUSTOM', connectionId: 'c1', shopDomain: 'My site', orderId: 'F-1', orderName: 'F-1' } });
  });

  it('first non-empty alternative wins; parts of one alternative are joined', () => {
    const mapping = m({
      fields: {
        name: { from: [['shipping.first_name', 'shipping.last_name'], ['billing.first_name', 'billing.last_name']], sep: ' ' },
        phone: { from: [['shipping.phone'], ['billing.phone']] },
        addressLine: { from: [['shipping.address_1', 'shipping.address_2'], ['billing.address_1', 'billing.address_2']] },
        city: { from: [['shipping.city', 'shipping.state'], ['billing.city', 'billing.state']] },
        amount: { from: [['total']] },
      },
    });
    const woo = {
      total: '899.00',
      shipping: { first_name: '', last_name: '', address_1: '', address_2: '', city: '', state: '', phone: '' },
      billing: { first_name: 'Karim', last_name: 'Adel', address_1: '8 Abbas El Akkad', address_2: 'Floor 3', city: 'Cairo', state: 'Cairo', phone: '+20 122 345 6789' },
    };
    const out = mapCustomOrder(woo, mapping, ctx);
    expect(out.recipient).toMatchObject({ name: 'Karim Adel', phone: '+201223456789' });
    expect(out.address.line).toBe('8 Abbas El Akkad, Floor 3, Cairo'); // "Cairo, Cairo" is not repeated
    const withShipping = { ...woo, shipping: { ...woo.shipping, first_name: 'Dina', last_name: 'Samy', address_1: '3 Makram Ebeid', city: 'Nasr City', phone: '01011112222' } };
    expect(mapCustomOrder(withShipping, mapping, ctx)).toMatchObject({ recipient: { name: 'Dina Samy', phone: '+201011112222' }, address: { line: '3 Makram Ebeid, Nasr City' } });
  });

  it('constants and defaults', () => {
    const mapping = m({ fields: { ...flat.fields, city: { from: [], default: 'Cairo' }, notes: { from: [['missing']], default: 'Fragile' }, landmark: { from: [], default: 'Next to the mall' } } });
    const out = mapCustomOrder({ ...order, area: undefined, city: undefined, notes: undefined }, mapping, ctx);
    expect(out.address).toMatchObject({ line: '12 شارع مكرم عبيد, Cairo', landmark: 'Next to the mall' });
    expect(out.notes).toBe('Fragile');
  });

  it('phone: first valid candidate, number types, split country code, alt phone', () => {
    const mapping = m({ fields: { ...flat.fields, phone: { from: [['p1'], ['code', 'p2'], ['p3']], sep: '' }, altPhone: { from: [['alt']] } } });
    const base = { ...order, phone: undefined };
    expect(mapCustomOrder({ ...base, p1: 'call me', p3: 1012345678 }, mapping, ctx).recipient.phone).toBe('+201012345678');
    expect(mapCustomOrder({ ...base, code: '+20', p2: '1112345678' }, mapping, ctx).recipient.phone).toBe('+201112345678');
    expect(mapCustomOrder({ ...base, p1: '01012345678', alt: '01012345678' }, mapping, ctx).recipient.altPhone).toBeNull();
    expect(mapCustomOrder({ ...base, p1: '01012345678', alt: '0122 000 1111' }, mapping, ctx).recipient.altPhone).toBe('+201220001111');
    expect(mapCustomOrder({ ...base, p1: '01012345678', alt: 'n/a' }, mapping, ctx).recipient.altPhone).toBeNull();
  });

  it('payment values → COD or prepaid', () => {
    const mapping = m({ fields: flat.fields, payment: { from: ['pay', 'paid'], codValues: ['cod', 'NOT_PAID'], prepaidValues: ['card', 'PAID', 'true'], otherwise: 'COD' } });
    const pay = (extra: Record<string, unknown>) => {
      const o = mapCustomOrder({ ...order, ...extra }, mapping, ctx);
      return [o.paymentMethod, o.codAmountCents, o.package?.declaredValueCents];
    };
    expect(pay({ pay: 'COD' })).toEqual(['COD', 45_000, 45_000]);
    expect(pay({ pay: 'Card' })).toEqual(['PREPAID', 0, 45_000]);
    expect(pay({ pay: 'not_paid' })).toEqual(['COD', 45_000, 45_000]);
    expect(pay({ pay: 'paid' })).toEqual(['PREPAID', 0, 45_000]);
    expect(pay({ paid: true })).toEqual(['PREPAID', 0, 45_000]);
    expect(pay({ paid: false })).toEqual(['COD', 45_000, 45_000]);
    expect(pay({ pay: 'الدفع عند الإستلام' })).toEqual(['COD', 45_000, 45_000]); // recognised without being listed
    expect(pay({ pay: 'Cash on Delivery (COD)' })).toEqual(['COD', 45_000, 45_000]); // connection codGateways
    expect(pay({ pay: 'something else' })).toEqual(['COD', 45_000, 45_000]);
    expect(pay({})).toEqual(['COD', 45_000, 45_000]);
    const prepaidByDefault = m({ fields: flat.fields, payment: { ...mapping.payment, otherwise: 'PREPAID' } });
    expect(mapCustomOrder({ ...order, pay: 'bank' }, prepaidByDefault, ctx)).toMatchObject({ paymentMethod: 'PREPAID', codAmountCents: 0 });
    expect(mapCustomOrder({ ...order, total: undefined, pay: 'card' }, mapping, ctx)).toMatchObject({ paymentMethod: 'PREPAID', codAmountCents: 0 });
  });

  it('piasters vs pounds, kg vs grams', () => {
    const piasters = m({ fields: { ...flat.fields, weight: { from: [['w']] } }, amountUnit: 'PIASTERS', weightUnit: 'G' });
    expect(mapCustomOrder({ ...order, total: 45_050, w: 750 }, piasters, ctx)).toMatchObject({ codAmountCents: 45_050, package: { weightGrams: 750 } });
    const pounds = m({ fields: { ...flat.fields, weight: { from: [['w']] } } });
    expect(mapCustomOrder({ ...order, total: '450.50', w: '0.75 kg' }, pounds, ctx)).toMatchObject({ codAmountCents: 45_050, package: { weightGrams: 750 } });
    expect(mapCustomOrder({ ...order, w: '' }, pounds, ctx).package?.weightGrams).toBe(1000); // connection default
  });

  it('line items → description, pieces and weight', () => {
    const mapping = m({ fields: { ...flat.fields, description: { from: [['product']] } }, items: { path: 'cart.items', name: ['title', 'product.name'], quantity: ['qty', 'quantity'], weight: ['weight'] } });
    const out = mapCustomOrder({ ...order, qty: undefined, cart: { items: [{ title: 'Linen shirt', qty: 2, weight: 0.4 }, { product: { name: 'Cap' }, quantity: '1', weight: '0.2' }, 'junk', { title: '', qty: 'x' }] } }, mapping, ctx);
    expect(out.package).toMatchObject({ description: '2× Linen shirt, 1× Cap', itemsCount: 4, weightGrams: 1000 });
    // No list in the payload → falls back to the flat description field.
    expect(mapCustomOrder(order, mapping, ctx).package).toMatchObject({ description: 'طقم كاسات', itemsCount: 2 });
  });

  it('coordinates only when both are valid', () => {
    const mapping = m({ fields: { ...flat.fields, lat: { from: [['geo.lat']] }, lng: { from: [['geo.lng']] } } });
    expect(mapCustomOrder({ ...order, geo: { lat: '30.0566', lng: 31.3433 } }, mapping, ctx).address).toMatchObject({ lat: 30.0566, lng: 31.3433 });
    expect(mapCustomOrder({ ...order, geo: { lat: 300, lng: 31 } }, mapping, ctx).address).toMatchObject({ lat: null, lng: null });
    expect(mapCustomOrder({ ...order, geo: { lat: 0, lng: 0 } }, mapping, ctx).address).toMatchObject({ lat: null, lng: null });
    expect(mapCustomOrder({ ...order, geo: { lat: 30 } }, mapping, ctx).address).toMatchObject({ lat: null, lng: null });
  });

  it('rejects orders that cannot become a shipment, with the same codes as the other connectors', () => {
    expect(code(() => mapCustomOrder('nope', flat, ctx))).toBe('INVALID_PAYLOAD');
    expect(code(() => mapCustomOrder([order], flat, ctx))).toBe('INVALID_PAYLOAD');
    expect(code(() => mapCustomOrder({ ...order, name: '' }, flat, ctx))).toBe('NO_RECIPIENT');
    expect(code(() => mapCustomOrder({ ...order, name: { first: 'x' } }, flat, ctx))).toBe('NO_RECIPIENT');
    expect(code(() => mapCustomOrder({ ...order, phone: '0131234567' }, flat, ctx))).toBe('INVALID_PHONE');
    expect(code(() => mapCustomOrder({ ...order, phone: '+966512345678' }, flat, ctx))).toBe('INVALID_PHONE');
    expect(code(() => mapCustomOrder({ ...order, phone: undefined }, flat, ctx))).toBe('INVALID_PHONE');
    expect(code(() => mapCustomOrder({ ...order, address: '' }, flat, ctx))).toBe('NO_SHIPPING_ADDRESS');
    expect(code(() => mapCustomOrder({ ...order, address: 'x' }, flat, ctx))).toBe('NO_SHIPPING_ADDRESS');
    expect(code(() => mapCustomOrder({ ...order, total: undefined }, flat, ctx))).toBe('INVALID_AMOUNT');
    expect(code(() => mapCustomOrder({ ...order, total: 'free' }, flat, ctx))).toBe('INVALID_AMOUNT');
    expect(code(() => mapCustomOrder({ ...order, total: -5 }, flat, ctx))).toBe('INVALID_AMOUNT');
    expect(code(() => mapCustomOrder({ ...order, total: 100_001 }, flat, ctx))).toBe('INVALID_AMOUNT');
    const withCurrency = m({ fields: { ...flat.fields, currency: { from: [['cur']] }, weight: { from: [['w']] } } });
    expect(code(() => mapCustomOrder({ ...order, cur: 'SAR' }, withCurrency, ctx))).toBe('UNSUPPORTED_CURRENCY');
    expect(code(() => mapCustomOrder({ ...order, cur: 'egp' }, withCurrency, ctx))).toBeNull();
    expect(code(() => mapCustomOrder({ ...order, cur: 'ج.م' }, withCurrency, ctx))).toBeNull();
    expect(code(() => mapCustomOrder({ ...order, w: 500 }, withCurrency, ctx))).toBe('INVALID_WEIGHT'); // 500 "kg": wrong unit
    try {
      mapCustomOrder({ ...order, phone: '12345' }, flat, ctx);
    } catch (err) {
      expect((err as Error).message).toBe('Recipient phone 12345 is not a valid Egyptian mobile number');
    }
  });

  it('clips long values to the column sizes', () => {
    const long = 'ا'.repeat(5000);
    const out = mapCustomOrder({ ...order, name: long, address: long, notes: long, product: long, order_id: 'x'.repeat(500) }, flat, ctx);
    expect(out.recipient.name).toHaveLength(150);
    expect(out.address.line).toHaveLength(500);
    expect(out.notes).toHaveLength(1000);
    expect(out.package?.description).toHaveLength(500);
    expect(out.externalId).toHaveLength(100);
    expect(out.brandReference).toHaveLength(100);
  });

  it('a mapping with an invalid path simply reads nothing', () => {
    const broken = { ...flat, fields: { ...flat.fields, name: { from: [['a[', '__proto__.x'], ['name']] } } };
    expect(mapCustomOrder(order, broken, ctx).recipient.name).toBe('منى السيد');
  });
});

describe('Universal connector — events, ids and batches', () => {
  const mapping = m({
    fields: { externalId: { from: [['id']] }, reference: { from: [['number']] }, name: { from: [['name']] }, phone: { from: [['phone']] }, addressLine: { from: [['address']] }, amount: { from: [['total']] } },
    cancel: { from: ['event', 'status'], values: ['cancelled', 'canceled', 'ملغي'] },
  });

  it('classifies create / cancel / ignore', () => {
    expect(classifyCustom({ id: 7, number: 'A-7', event: 'order.created' }, mapping)).toEqual({ kind: 'create', externalId: '7', autoId: false, reference: 'A-7' });
    expect(classifyCustom({ id: 7, event: 'order.cancelled' }, mapping)).toMatchObject({ kind: 'cancel', externalId: '7', reference: '7' });
    expect(classifyCustom({ id: 7, status: 'CANCELED' }, mapping).kind).toBe('cancel');
    expect(classifyCustom({ id: 7, status: 'مُلغى' }, mapping).kind).toBe('cancel');
    expect(classifyCustom({ id: 7, status: 'cancellation_requested' }, mapping).kind).toBe('create'); // whole words only
    expect(classifyCustom('x', mapping)).toMatchObject({ kind: 'ignore', externalId: '' });
    const gated = m({ ...mapping, onlyWhen: { from: ['status'], values: ['confirmed', 'processing'] } });
    expect(classifyCustom({ id: 1, status: 'Confirmed' }, gated).kind).toBe('create');
    expect(classifyCustom({ id: 1, status: 'pending' }, gated)).toMatchObject({ kind: 'ignore', reason: 'Status "pending" is not in the list of statuses to import' });
    expect(classifyCustom({ id: 1 }, gated)).toMatchObject({ kind: 'ignore', reason: 'The status field is empty' });
    expect(classifyCustom({ id: 1, status: 'cancelled' }, gated).kind).toBe('cancel'); // cancel wins over the gate
  });

  it('derives a stable id from the payload when none is mapped', () => {
    const a = classifyCustom({ name: 'A', phone: '1', nested: { x: 1, y: [1, 2] } }, mapping);
    const b = classifyCustom({ nested: { y: [1, 2], x: 1 }, phone: '1', name: 'A' }, mapping); // key order does not matter
    const c = classifyCustom({ name: 'B', phone: '1', nested: { x: 1, y: [1, 2] } }, mapping);
    expect(a.autoId).toBe(true);
    expect(a.externalId).toMatch(/^auto:[0-9a-f]{40}$/);
    expect(a.reference).toBeNull();
    expect(b.externalId).toBe(a.externalId);
    expect(c.externalId).not.toBe(a.externalId);
    const out = mapCustomOrder({ name: 'Ali Omar', phone: '01012345678', address: '12 Tahrir St', total: 10 }, mapping, ctx);
    expect(out.externalId).toMatch(/^auto:/);
    expect(out.brandReference).toBeNull();
    expect((out.metadata as { integration: { orderId: unknown } }).integration.orderId).toBeNull();
  });

  it('hashing a deeply nested or circular-looking payload is bounded', () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 5000; i++) deep = { d: deep };
    expect(autoExternalId(deep)).toMatch(/^auto:[0-9a-f]{40}$/);
    expect(autoExternalId({ list: Array.from({ length: 100_000 }, (_, i) => i) })).toMatch(/^auto:/);
  });

  it('finds the order(s): body, mapped root, lists and the batch limit', () => {
    expect(extractOrders({ a: 1 }, { root: '' })).toEqual({ orders: [{ a: 1 }], batch: false, overflow: 0 });
    expect(extractOrders({ data: { order: { a: 1 } } }, { root: 'data.order' })).toEqual({ orders: [{ a: 1 }], batch: false, overflow: 0 });
    expect(extractOrders([{ a: 1 }, { a: 2 }], { root: '' })).toEqual({ orders: [{ a: 1 }, { a: 2 }], batch: true, overflow: 0 });
    expect(extractOrders({ orders: [{ a: 1 }] }, { root: 'orders' })).toMatchObject({ batch: true });
    expect(extractOrders('text', { root: '' }).orders).toEqual([]);
    expect(extractOrders({ data: 5 }, { root: 'data' }).orders).toEqual([]);
    expect(extractOrders({}, { root: 'missing' }).orders).toEqual([]);
    const big = extractOrders(Array.from({ length: CUSTOM_LIMITS.maxBatch + 7 }, (_, i) => ({ i })), { root: '' });
    expect(big.orders).toHaveLength(CUSTOM_LIMITS.maxBatch);
    expect(big.overflow).toBe(7);
  });
});

describe('Universal connector — mapping validation', () => {
  const valid = {
    version: 1, root: 'data',
    fields: { name: { from: [['name']] }, phone: { from: ['phone', ['mobile']] }, addressLine: { from: [['address']], sep: ' - ' }, amount: { from: [['total']] }, city: { from: [], default: 'Cairo' }, nonsense: { from: [['x']] } },
    items: { path: 'items', name: ['name'], quantity: ['qty'] },
    payment: { from: ['payment'], codValues: ['cod', ' COD ', 'cod'], otherwise: 'PREPAID' },
    cancel: { from: ['status'] },
    extra: 'dropped',
  };

  it('normalises a valid mapping and drops unknown keys', () => {
    const out = parseMapping(valid, { complete: true });
    expect(out.root).toBe('data');
    expect(Object.keys(out.fields).sort()).toEqual(['addressLine', 'amount', 'city', 'name', 'phone']);
    expect(out.fields.phone).toEqual({ from: [['phone'], ['mobile']] }); // a bare string is a one-path alternative
    expect(out.fields.addressLine?.sep).toBe(' - ');
    expect(out.fields.city).toEqual({ from: [], default: 'Cairo' });
    expect(out.items).toEqual({ path: 'items', name: ['name'], quantity: ['qty'], weight: [] });
    expect(out.payment).toMatchObject({ from: ['payment'], codValues: ['cod', 'COD'], otherwise: 'PREPAID' });
    expect(out.payment.prepaidValues.length).toBeGreaterThan(0); // defaults when omitted
    expect(out.cancel?.values).toContain('cancelled');
    expect(out).not.toHaveProperty('extra');
    expect(out.amountUnit).toBe('EGP');
    expect(parseMapping(JSON.parse(JSON.stringify(out)), { complete: true })).toEqual(out); // idempotent
  });

  const issues = (raw: unknown, complete = true) => {
    try {
      parseMapping(raw, { complete });
    } catch (err) {
      if (err instanceof MappingConfigError) return err.issues.map((i) => `${i.field}:${i.code}`);
      throw err;
    }
    return [];
  };

  it('lists every problem with the field it belongs to', () => {
    expect(issues(null)).toEqual(['mapping:INVALID']);
    expect(issues('x')).toEqual(['mapping:INVALID']);
    expect(issues([])).toEqual(['mapping:INVALID']);
    expect(issues({})).toEqual(['fields.name:REQUIRED', 'fields.phone:REQUIRED', 'fields.addressLine:REQUIRED', 'fields.amount:REQUIRED']);
    expect(issues({}, false)).toEqual([]); // the editor may preview an unfinished mapping
    expect(issues({ ...valid, fields: { ...valid.fields, amount: undefined }, payment: { from: [], otherwise: 'PREPAID' } })).toEqual([]); // prepaid-only: no amount needed
    expect(issues({ ...valid, fields: { ...valid.fields, phone: { from: [['a..b']] } } })).toEqual(['fields.phone.from[0][0]:INVALID_PATH', 'fields.phone:REQUIRED']);
    expect(issues({ ...valid, fields: { ...valid.fields, name: { from: [['__proto__.x']] } } })).toContain('fields.name.from[0][0]:INVALID_PATH');
    expect(issues({ ...valid, fields: { ...valid.fields, name: 'name' } })).toContain('fields.name:INVALID');
    expect(issues({ ...valid, fields: { ...valid.fields, name: { from: 'name' } } })).toContain('fields.name.from:INVALID');
    expect(issues({ ...valid, root: 'a[' })).toEqual(['root:INVALID_PATH']);
    expect(issues({ ...valid, amountUnit: 'USD' })).toEqual(['amountUnit:INVALID']);
    expect(issues({ ...valid, weightUnit: 'lb' })).toEqual(['weightUnit:INVALID']);
    expect(issues({ ...valid, payment: { from: ['p'], otherwise: 'MAYBE' } })).toEqual(['payment.otherwise:INVALID']);
    expect(issues({ ...valid, items: 'items' })).toEqual(['items:INVALID']);
    expect(issues({ ...valid, items: { path: '' } })).toEqual(['items.path:INVALID_PATH']);
    expect(issues({ ...valid, onlyWhen: { from: ['status'], values: [] } })).toEqual(['onlyWhen.values:REQUIRED']);
    expect(issues({ ...valid, cancel: { from: ['status'], values: ['x'.repeat(500)] } })).toEqual(['cancel.values:INVALID']);
  });

  it('bounds the size of a mapping', () => {
    const many = Array.from({ length: 50 }, (_, i) => [`p${i}`]);
    expect(issues({ ...valid, fields: { ...valid.fields, name: { from: many } } })).toEqual(['fields.name.from:TOO_MANY']);
    expect(issues({ ...valid, fields: { ...valid.fields, name: { from: [many.map((x) => x[0])] } } })).toEqual(['fields.name.from[0]:TOO_MANY']);
    expect(issues({ ...valid, payment: { from: ['p'], codValues: Array.from({ length: 100 }, (_, i) => `v${i}`) } })).toEqual(['payment.codValues:TOO_MANY']);
    expect(issues({ ...valid, fields: { ...valid.fields, notes: { from: [], default: 'x'.repeat(501) } } })).toEqual(['fields.notes.default:INVALID']);
  });

  it('does not keep references into (or prototypes from) the input', () => {
    const hostile = JSON.parse('{"__proto__": {"root": "evil"}, "fields": {"__proto__": {"name": {"from": [["evil"]]}}, "constructor": {"from": [["x"]]}}}');
    const out = parseMapping(hostile, { complete: false });
    expect(out.root).toBe('');
    expect(out.fields).toEqual({});
    expect(Object.getPrototypeOf(out.fields)).toBe(Object.prototype);
  });

  it('every built-in preset is a valid, complete mapping that maps its own sample', () => {
    for (const preset of CUSTOM_PRESETS) {
      expect(parseMapping(JSON.parse(JSON.stringify(preset.mapping)), { complete: true })).toEqual(preset.mapping);
      const order = extractOrders(preset.sample, preset.mapping).orders[0];
      const out = mapCustomOrder(order, preset.mapping, ctx);
      expect(out.recipient.phone).toMatch(/^\+201\d{9}$/);
      expect(out.address.line.length).toBeGreaterThan(8);
      expect(out.codAmountCents).toBeGreaterThan(0);
      expect(out.brandReference).toBeTruthy();
      if (preset.kind === 'platform') expect(preset.docsUrl).toMatch(/^https:\/\//);
    }
    const byId = Object.fromEntries(CUSTOM_PRESETS.map((p) => [p.id, mapCustomOrder(extractOrders(p.sample, p.mapping).orders[0], p.mapping, ctx)]));
    expect(byId['magento2-order']).toMatchObject({ brandReference: '000000003', externalId: '3', recipient: { name: 'Salma Adel' }, address: { line: '45 El Nozha St, Floor 2, Heliopolis, Cairo' }, codAmountCents: 165_000, package: { description: '1× Radiant Tee-M-Orange', weightGrams: 1000 } });
    expect(byId['wix-ecom-order']).toMatchObject({ brandReference: '10002', recipient: { name: 'Nour Hassan' }, address: { line: '5 Tahrir St, Dokki, Apt 12, Giza' }, paymentMethod: 'COD', codAmountCents: 54_800, notes: 'Leave with the doorman' });
    expect(byId['nested-order']).toMatchObject({ brandReference: 'A-1042', externalId: '58231', package: { description: '2× Linen shirt, 1× Cap', itemsCount: 3, weightGrams: 1000 } });
  });
});

describe('Universal connector — listing paths (hostile input)', () => {
  it('lists leaves and lists with a short preview', () => {
    const paths = listPaths({ id: 5, customer: { name: 'Omar', vip: true, note: null }, items: [{ name: 'A', qty: 2 }, { name: 'B', qty: 1 }], tags: ['x', 'y', 'z', 'w'], 'odd.key': 1 });
    expect(paths).toEqual([
      { path: 'id', type: 'number', preview: '5' },
      { path: 'customer.name', type: 'string', preview: 'Omar' },
      { path: 'customer.vip', type: 'boolean', preview: 'true' },
      { path: 'customer.note', type: 'null', preview: '' },
      { path: 'items', type: 'list', preview: '2 items' },
      { path: 'items[0].name', type: 'string', preview: 'A' },
      { path: 'items[0].qty', type: 'number', preview: '2' },
      { path: 'tags', type: 'list', preview: '4 items' },
      { path: 'tags[0]', type: 'string', preview: 'x' },
      { path: 'tags[1]', type: 'string', preview: 'y' },
      { path: 'tags[2]', type: 'string', preview: 'z' },
      { path: '["odd.key"]', type: 'number', preview: '1' },
    ]);
    for (const p of paths) expect(() => parsePath(p.path)).not.toThrow();
  });

  it('stays bounded on huge, deep and wide payloads', () => {
    const wide = Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`k${i}`, i]));
    expect(listPaths(wide).length).toBeLessThanOrEqual(CUSTOM_LIMITS.maxListedPaths);
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 10_000; i++) deep = { d: deep };
    expect(listPaths(deep)).toEqual([]); // nothing within reach, no stack overflow
    const started = Date.now();
    const bomb = { a: Array.from({ length: 200_000 }, () => ({ b: Array.from({ length: 5 }, () => ({ c: 'x'.repeat(100) })) })) };
    expect(listPaths(bomb).length).toBeLessThan(10);
    expect(suggestMapping(bomb).mapping.fields).toEqual({});
    expect(suggestMapping(wide).missing).toEqual(['name', 'phone', 'addressLine', 'amount']);
    expect(Date.now() - started).toBeLessThan(2000);
    for (const junk of [null, undefined, 5, 'x', true, [], [[[]]], [1, 2, 3], { a: undefined }]) {
      expect(() => suggestMapping(junk)).not.toThrow();
      expect(() => listPaths(junk)).not.toThrow();
    }
  });

  it('mapping a hostile order is bounded too', () => {
    const mapping = m({
      fields: { name: { from: [['name']] }, phone: { from: [['phone']] }, addressLine: { from: [['address']] }, amount: { from: [['total']] } },
      items: { path: 'items', name: ['name'], quantity: ['qty'], weight: ['w'] },
    });
    const items = Array.from({ length: 100_000 }, (_, i) => ({ name: `Item ${i}`, qty: 1e9, w: 1e-9 }));
    const out = mapCustomOrder({ name: 'Ali Omar', phone: '01012345678', address: '12 Tahrir St', total: '10', items }, mapping, ctx);
    expect(out.package?.itemsCount).toBe(10_000); // capped
    expect(out.package?.description?.length).toBeLessThanOrEqual(500);
  });
});

describe('Universal connector — auto-suggest', () => {
  const run = (sample: unknown) => {
    const s = suggestMapping(sample);
    const order = extractOrders(sample, s.mapping).orders[0];
    return { ...s, out: mapCustomOrder(order, s.mapping, ctx) };
  };

  it('flat English form', () => {
    const { mapping, missing, out } = run({ order_id: 1042, full_name: 'Omar Khaled', mobile: '01001234567', address: '8 Abbas El Akkad St', city: 'Nasr City', governorate: 'Cairo', total_price: '1,250.50', product: 'Sneakers', quantity: 2, notes: 'Call first', payment_method: 'cod', status: 'new' });
    expect(missing).toEqual([]);
    expect(mapping.root).toBe('');
    expect(mapping.payment.from).toEqual(['payment_method']);
    expect(mapping.cancel?.from).toEqual(['status']);
    expect(out).toMatchObject({
      externalId: '1042', recipient: { name: 'Omar Khaled', phone: '+201001234567' }, address: { line: '8 Abbas El Akkad St, Nasr City, Cairo' },
      codAmountCents: 125_050, paymentMethod: 'COD', notes: 'Call first', package: { description: 'Sneakers', itemsCount: 2 },
    });
  });

  it('flat Arabic form (Google-Forms style questions)', () => {
    const { missing, out } = run({ 'الاسم بالكامل': 'منى السيد', 'رقم الموبايل': '٠١٠١٢٣٤٥٦٧٨', 'رقم موبايل آخر': '01112345678', 'العنوان بالتفصيل': '١٢ شارع مكرم عبيد', 'المنطقة': 'مدينة نصر', 'المحافظة': 'القاهرة', 'المنتج': 'طقم كاسات', 'الكمية': '٢', 'الإجمالي': '٤٥٠', 'ملاحظات': 'بعد الساعة ٥' });
    expect(missing).toEqual([]);
    expect(out).toMatchObject({
      recipient: { name: 'منى السيد', phone: '+201012345678', altPhone: '+201112345678' }, address: { line: '١٢ شارع مكرم عبيد, مدينة نصر, القاهرة' },
      codAmountCents: 45_000, notes: 'بعد الساعة ٥', package: { description: 'طقم كاسات', itemsCount: 2 },
    });
  });

  it('WooCommerce-like billing / shipping with line_items', () => {
    const woo = {
      id: 727, number: '727', status: 'processing', currency: 'EGP', total: '899.00', payment_method: 'cod', payment_method_title: 'Cash on delivery', customer_note: 'Ring the bell',
      billing: { first_name: 'Karim', last_name: 'Adel', company: '', address_1: '8 Abbas El Akkad', address_2: 'Floor 3', city: 'Nasr City', state: 'Cairo', postcode: '11765', country: 'EG', email: 'k@example.com', phone: '01223456789' },
      shipping: { first_name: '', last_name: '', company: '', address_1: '', address_2: '', city: '', state: '', postcode: '', country: '' },
      line_items: [{ id: 1, name: 'Sneakers', product_id: 9, quantity: 1, total: '899.00', sku: 'SN-1' }],
      shipping_lines: [{ id: 2, method_title: 'Flat rate', total: '50.00' }],
    };
    const { mapping, missing, out } = run(woo);
    expect(missing).toEqual([]);
    expect(mapping.fields.name?.from).toEqual([['shipping.first_name', 'shipping.last_name'], ['billing.first_name', 'billing.last_name']]);
    expect(mapping.fields.addressLine?.from).toEqual([['shipping.address_1', 'shipping.address_2'], ['billing.address_1', 'billing.address_2']]);
    expect(mapping.items).toMatchObject({ path: 'line_items', quantity: ['quantity'] });
    expect(mapping.fields.amount?.from).toEqual([['total']]);
    expect(out).toMatchObject({
      externalId: '727', brandReference: '727', recipient: { name: 'Karim Adel', phone: '+201223456789' }, address: { line: '8 Abbas El Akkad, Floor 3, Nasr City, Cairo' },
      codAmountCents: 89_900, paymentMethod: 'COD', notes: 'Ring the bell', package: { description: '1× Sneakers', itemsCount: 1 },
    });
  });

  it('Shopify-like shipping_address + customer, order "name" is not the recipient', () => {
    const shopify = {
      id: 820982911946154500, name: '#1001', order_number: 1001, currency: 'EGP', total_price: '598.00', financial_status: 'pending', gateway: 'Cash on Delivery (COD)', note: null, phone: null,
      customer: { id: 115310627314723950, first_name: 'Hana', last_name: 'Fathy', phone: '+201112223334', default_address: { address1: 'Old address', city: 'Giza', phone: '' } },
      shipping_address: { first_name: 'Hana', last_name: 'Fathy', name: 'Hana Fathy', address1: '12 Makram Ebeid St', address2: 'Apt 7', city: 'Nasr City', province: 'Cairo', phone: '011 1222 3334', latitude: 30.0566, longitude: 31.3433 },
      line_items: [{ title: 'Linen shirt', name: 'Linen shirt - M', quantity: 2, grams: 400, price: '299.00' }],
    };
    const { mapping, out } = run(shopify);
    expect(mapping.fields.name?.from[0]).toEqual(['shipping_address.first_name', 'shipping_address.last_name']);
    expect(JSON.stringify(mapping.fields.name)).not.toContain('"name"]'); // never the order name "#1001"
    expect(mapping.fields.externalId?.from).toEqual([['id']]);
    expect(mapping.fields.reference?.from).toEqual([['order_number']]);
    expect(out).toMatchObject({
      recipient: { name: 'Hana Fathy', phone: '+201112223334' }, address: { line: '12 Makram Ebeid St, Apt 7, Nasr City, Cairo', lat: 30.0566, lng: 31.3433 },
      codAmountCents: 59_800, paymentMethod: 'COD', package: { description: "2× Linen shirt - M", itemsCount: 2, weightGrams: 800 },
    });
  });

  it('event envelope with customer.{name,phone}, nested totals and items[]', () => {
    const { mapping, missing, out } = run({
      event: 'order.created',
      data: {
        id: 99001, reference: 'R-7001', status: { slug: 'under_review', name: 'Under review' }, payment: { method: 'card', status: 'paid' }, total: { amount: 1250.5, currency: 'EGP' },
        store: { name: 'Nile Threads', phone: '0223456789' },
        customer: { name: 'Hana Fathy', phone: '+20 111 222 3334', email: 'h@example.com' },
        shipping: { address: { street: '12 Makram Ebeid St', district: 'Nasr City', city: { id: 3, name: 'Cairo' } }, cost: { amount: 50 } },
        products: [{ title: 'Linen shirt', qty: 2 }, { title: 'Cap', qty: 1 }],
      },
    });
    expect(missing).toEqual([]);
    expect(mapping.fields.name?.from).toEqual([['data.customer.name']]); // not data.store.name
    expect(mapping.fields.amount?.from).toEqual([['data.total.amount']]); // not shipping.cost.amount
    expect(mapping.cancel?.from).toContain('event');
    expect(out).toMatchObject({
      externalId: '99001', brandReference: 'R-7001', recipient: { name: 'Hana Fathy', phone: '+201112223334' }, address: { line: '12 Makram Ebeid St, Nasr City, Cairo' },
      package: { description: '2× Linen shirt, 1× Cap', itemsCount: 3, declaredValueCents: 125_050 },
    });
  });

  it('a list of orders (top-level or wrapped) is a batch; a list of line items is not', () => {
    const o = (i: number) => ({ id: i, name: `Customer ${i}`, phone: `0101234567${i}`, address: `${i} Tahrir St, Dokki`, total: 100 + i });
    const top = suggestMapping([o(1), o(2)]);
    expect(top).toMatchObject({ batch: true, missing: [] });
    expect(top.mapping.root).toBe('');
    const wrapped = suggestMapping({ count: 2, orders: [o(1), o(2)] });
    expect(wrapped.batch).toBe(true);
    expect(wrapped.mapping.root).toBe('orders');
    expect(wrapped.mapping.fields.phone?.from).toEqual([['phone']]);
    const single = suggestMapping({ ...o(1), items: [{ name: 'Shirt', phone: 'n/a', address: 'n/a' }] });
    expect(single).toMatchObject({ batch: false });
    expect(single.mapping.root).toBe('');
  });

  it('keys with a unit suffix and a nested payment type (order inside an event envelope)', () => {
    const sample = {
      event: 'order.created',
      data: {
        order: {
          ref: 'W-7781',
          state: 'new',
          customer: { name: 'Mona Adel', phone: '01223344556' },
          delivery: { street: '14 Makram Ebeid St', district: 'Nasr City', city: 'Cairo' },
          totals: { subtotal_piasters: 84_900, grand_total_piasters: 89_900 },
          payment: { type: 'card' },
          items: [{ title: 'Leather bag', qty: 1, weight_g: 800 }],
        },
      },
    };
    const { mapping, missing, out } = run(sample);
    expect(missing).toEqual([]);
    expect(mapping.fields.amount?.from).toEqual([['data.order.totals.grand_total_piasters']]);
    expect(mapping.amountUnit).toBe('PIASTERS');
    expect(mapping.payment.from).toEqual(['data.order.payment.type']);
    expect(mapping.items).toMatchObject({ path: 'data.order.items', name: ['title'], quantity: ['qty'], weight: ['weight_g'] });
    expect(mapping.weightUnit).toBe('G');
    expect(out).toMatchObject({ paymentMethod: 'PREPAID', recipient: { phone: '+201223344556' }, package: { weightGrams: 800, declaredValueCents: 89_900, description: '1× Leather bag' } });
  });

  it('reports what it could not find, and never guesses ids from the customer', () => {
    const s = suggestMapping({ customer: { id: 55, email: 'x@example.com' }, items: [{ id: 9, name: 'Shirt' }], something: 'else' });
    expect(s.missing).toEqual(['name', 'phone', 'addressLine', 'amount']);
    expect(s.mapping.fields.externalId).toBeUndefined();
  });
});

describe('Universal connector — request authentication', () => {
  const secret = 'gtin_test_secret';
  const raw = Buffer.from('{"id":1}');
  const auth = { allowUrlToken: true, signatureHeader: null };
  const req = (headers: Record<string, string>, token: string | null = null, rawBody: Buffer | null = raw) => ({ headers, rawBody: rawBody ?? undefined, body: {}, token });

  it('accepts HMAC (hex, base64, sha256= prefix, timestamped), header secret and URL token', () => {
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': hexHmac(secret, raw) }), [secret], auth)).toBe('hmac');
    expect(verifyCustomRequest(req({ 'x-signature': base64Hmac(secret, raw) }), [secret], auth)).toBe('hmac');
    expect(verifyCustomRequest(req({ 'x-hub-signature-256': `sha256=${hexHmac(secret, raw)}` }), [secret], auth)).toBe('hmac');
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': signPayload(secret, raw.toString()) }), [secret], auth)).toBe('hmac');
    expect(verifyCustomRequest(req({ authorization: `Bearer ${secret}` }), [secret], auth)).toBe('header');
    expect(verifyCustomRequest(req({ 'x-goturtle-token': secret }), [secret], auth)).toBe('header');
    expect(verifyCustomRequest(req({}, secret), [secret], auth)).toBe('url');
    expect(verifyCustomRequest(req({ 'x-my-sig': hexHmac(secret, raw) }), [secret], { ...auth, signatureHeader: 'X-My-Sig' })).toBe('hmac');
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': hexHmac('own', raw) }), ['own', secret], auth)).toBe('hmac'); // merchant's own signing secret
  });

  it('refuses everything else', () => {
    expect(verifyCustomRequest(req({}), [secret], auth)).toBeNull();
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': hexHmac('wrong', raw) }), [secret], auth)).toBeNull();
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': hexHmac(secret, Buffer.from('{"id":2}')) }), [secret], auth)).toBeNull();
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': signPayload(secret, raw.toString(), Math.floor(Date.now() / 1000) - 3600) }), [secret], auth)).toBeNull(); // replay
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': hexHmac(secret, raw) }, null, null), [secret], auth)).toBeNull(); // no raw body (form post)
    expect(verifyCustomRequest(req({ authorization: 'Bearer nope' }), [secret], auth)).toBeNull();
    expect(verifyCustomRequest(req({}, 'nope'), [secret], auth)).toBeNull();
    expect(verifyCustomRequest(req({}, ''), [secret, '', null, undefined], auth)).toBeNull();
    expect(verifyCustomRequest(req({}, secret), [secret], { ...auth, allowUrlToken: false })).toBeNull();
    // A signature header that is present must verify: no silent downgrade to the URL token.
    expect(verifyCustomRequest(req({ 'x-goturtle-signature': 'garbage' }, secret), [secret], auth)).toBeNull();
    expect(verifyCustomRequest(req({ 'x-my-sig': hexHmac(secret, raw) }), [secret], auth)).toBeNull(); // header not configured
  });
});
