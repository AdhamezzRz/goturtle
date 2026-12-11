// GoTurtle API with Node.js 18+ (built-in fetch, no packages).
const API = process.env.GOTURTLE_API_URL ?? 'https://YOUR-GOTURTLE/api/v1';
const KEY = process.env.GOTURTLE_API_KEY; // your secret key: gt_live_…
const reference = process.env.ORDER_REFERENCE ?? '1042'; // your own order number

async function goturtle(method, path, body, headers = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { 'X-Api-Key': KEY, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  // Errors always look like { statusCode, code, message, details? }.
  if (!res.ok) throw Object.assign(new Error(data.message), { status: res.status, code: data.code, details: data.details });
  return data;
}

// [create]
// One request creates the shipment: the zone and the fees are worked out from the address.
// Send the same Idempotency-Key again after a timeout and you get the first shipment back, never a second one.
const order = await goturtle(
  'POST',
  '/orders',
  {
    brandReference: reference,
    recipient: { name: 'Mohamed Hassan', phone: '01012345678' },
    address: { line: '12 Makram Ebeid St, Nasr City', building: '12', floor: '3', apartment: '7' },
    package: { description: '2 t-shirts', itemsCount: 2, weightGrams: 800 },
    paymentMethod: 'COD',
    codAmountCents: 45000, // 450 EGP, always in piasters
    serviceLevel: 'STANDARD',
  },
  { 'Idempotency-Key': `order-${reference}` },
);
console.log('Tracking number:', order.trackingNumber);

// [label]
// A link to the printable 4x6 label. It opens in any browser for 15 minutes and carries no API key.
const label = await goturtle('POST', `/orders/${order.id}/label-link`);
console.log('Print:', label.url);

// [status]
// Read the current status at any time. Webhooks push the same changes to you as they happen.
const current = await goturtle('GET', `/orders/${order.id}`);
console.log('Status:', current.status, 'updated', current.updatedAt);

// [cancel]
// Possible until the courier picks the parcel up (CREATED, PICKUP_ASSIGNED or ON_HOLD).
try {
  const cancelled = await goturtle('POST', `/orders/${order.id}/cancel`, { reason: 'Customer changed their mind' });
  console.log('Now:', cancelled.status);
} catch (error) {
  if (error.code === 'NOT_CANCELLABLE') console.log('Already with the courier — ask GoTurtle support for a return.');
  else throw error;
}
