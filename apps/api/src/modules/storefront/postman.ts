import type { OpenAPIObject } from '@nestjs/swagger';

/**
 * Builds a Postman collection (v2.1) for integrators from the live OpenAPI
 * document: the operations an API key can call, grouped the way an integration
 * is written. Paths, parameters and summaries come from the document, so the
 * collection follows the API; request bodies use the examples below (each one
 * is exercised by the e2e suite) or are derived from the schema.
 */

type Json = Record<string, unknown>;
interface Op {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string; // as in the OpenAPI document, e.g. /api/v1/orders/{id}
  name: string;
  /** auth: collection default (API key) unless stated. */
  auth?: 'none' | 'publishable';
  body?: Json;
  headers?: Array<{ key: string; value: string; description?: string }>;
  /** Path/query values to pre-fill, keyed by parameter name. */
  values?: Record<string, string>;
  /** Postman test script lines. */
  test?: string[];
}

export const EXAMPLE_ORDER_BODY = {
  brandReference: '1042',
  recipient: { name: 'Mohamed Hassan', phone: '01012345678' },
  address: { line: '12 Makram Ebeid St, Nasr City', building: '12', floor: '3', apartment: '7' },
  package: { description: '2 t-shirts', itemsCount: 2, weightGrams: 800 },
  paymentMethod: 'COD',
  codAmountCents: 45000,
  serviceLevel: 'STANDARD',
};

export const EXAMPLE_QUOTE_BODY = { address: 'Nasr City, Makram Ebeid St', weightGrams: 800, paymentMethod: 'COD', codAmountCents: 45000, serviceLevel: 'STANDARD' };

const FOLDERS: Array<{ name: string; description: string; ops: Op[] }> = [
  {
    name: '1. Shipments',
    description: 'Create a shipment, read it, list with filters, change it, cancel it.',
    ops: [
      {
        method: 'post',
        path: '/api/v1/orders',
        name: 'Create a shipment',
        body: EXAMPLE_ORDER_BODY,
        headers: [{ key: 'Idempotency-Key', value: '{{$guid}}', description: 'Reuse the same value when you retry the same order' }],
        test: [
          'const o = pm.response.json();',
          'if (o.id) { pm.collectionVariables.set("orderId", o.id); pm.collectionVariables.set("trackingNumber", o.trackingNumber); }',
          'pm.test("shipment created", () => pm.expect(pm.response.code).to.be.oneOf([200, 201]));',
        ],
      },
      { method: 'get', path: '/api/v1/orders/{id}', name: 'Get a shipment', values: { id: '{{orderId}}' } },
      { method: 'get', path: '/api/v1/orders/by-tracking/{trackingNumber}', name: 'Get a shipment by tracking number', values: { trackingNumber: '{{trackingNumber}}' } },
      { method: 'get', path: '/api/v1/orders', name: 'List shipments (filters)', values: { pageSize: '25', status: 'CREATED,OUT_FOR_DELIVERY', dateField: 'updatedAt' } },
      { method: 'patch', path: '/api/v1/orders/{id}', name: 'Change a shipment before pickup', values: { id: '{{orderId}}' }, body: { notes: 'Call before arriving', package: { weightGrams: 1200 } } },
      { method: 'post', path: '/api/v1/orders/{id}/cancel', name: 'Cancel a shipment', values: { id: '{{orderId}}' }, body: { reason: 'Customer cancelled' } },
    ],
  },
  {
    name: '2. Labels',
    description: 'Print the 4×6 shipping label.',
    ops: [
      { method: 'get', path: '/api/v1/orders/{id}/label', name: 'Label (printable HTML)', values: { id: '{{orderId}}' } },
      { method: 'post', path: '/api/v1/orders/{id}/label-link', name: 'Label link for a browser (15 min)', values: { id: '{{orderId}}' } },
      { method: 'post', path: '/api/v1/orders/labels', name: 'Label data for several shipments', body: { ids: ['{{orderId}}'] } },
    ],
  },
  {
    name: '3. Fees and areas',
    description: 'Quote the delivery fee and look up the areas GoTurtle serves.',
    ops: [
      { method: 'post', path: '/api/v1/pricing/quote', name: 'Quote a delivery fee', body: EXAMPLE_QUOTE_BODY },
      { method: 'get', path: '/api/v1/pricing/rate-card', name: 'My rate card' },
      { method: 'get', path: '/api/v1/network/zones/serviceable', name: 'Areas GoTurtle delivers to', auth: 'none' },
      { method: 'post', path: '/api/v1/network/detect-zone', name: 'Detect the area of an address', body: { address: 'مدينة نصر، شارع مكرم عبيد' } },
    ],
  },
  {
    name: '4. Tracking',
    description: 'Public tracking, as shown on the tracking page.',
    ops: [{ method: 'get', path: '/api/v1/track/{trackingNumber}', name: 'Track a shipment (public)', auth: 'none', values: { trackingNumber: '{{trackingNumber}}' } }],
  },
  {
    name: '5. Website widgets',
    description: 'What the embeddable widgets call. The quote needs a publishable key and an allowed Origin.',
    ops: [
      { method: 'get', path: '/api/v1/widgets/areas', name: 'Areas (widget)', auth: 'none' },
      {
        method: 'get',
        path: '/api/v1/widgets/quote',
        name: 'Fee for an area (widget)',
        auth: 'publishable',
        values: { pk: '{{publishableKey}}', zoneId: '{{zoneId}}', codAmountCents: '45000' },
        headers: [{ key: 'Origin', value: '{{websiteOrigin}}', description: 'Browsers send this automatically; it must be in the key\'s allowed list' }],
      },
      { method: 'get', path: '/api/v1/widgets/track/{trackingNumber}', name: 'Track (widget)', auth: 'none', values: { trackingNumber: '{{trackingNumber}}' } },
    ],
  },
  {
    name: '6. Store plugins',
    description: 'How a store plugin connects with its API key (used by GoTurtle for WooCommerce).',
    ops: [
      { method: 'get', path: '/api/v1/plugins/woocommerce', name: 'WooCommerce plugin: latest version', auth: 'none' },
      {
        method: 'put',
        path: '/api/v1/plugins/connection',
        name: 'Connect a store',
        body: { platform: 'WOOCOMMERCE', siteUrl: 'https://shop.example.com', webhookUrl: 'https://shop.example.com/wp-json/goturtle/v1/webhook', pluginVersion: '1.0.0' },
      },
    ],
  },
];

/** Operations listed in the collection, for tests: [METHOD, path]. */
export const POSTMAN_OPERATIONS = FOLDERS.flatMap((f) => f.ops.map((o) => [o.method.toUpperCase(), o.path] as const));

export function buildPostmanCollection(doc: OpenAPIObject, baseUrl: string) {
  const missing: string[] = [];
  const item = FOLDERS.map((folder) => ({
    name: folder.name,
    description: folder.description,
    item: folder.ops.flatMap((op) => {
      const spec = (doc.paths?.[op.path] as Record<string, Json> | undefined)?.[op.method] as Json | undefined;
      if (!spec) {
        missing.push(`${op.method.toUpperCase()} ${op.path}`);
        return [];
      }
      return [toItem(op, spec)];
    }),
  }));
  return {
    info: {
      name: 'GoTurtle API — integrations',
      description:
        `Generated from the OpenAPI document of ${baseUrl} (API ${doc.info?.version ?? ''}). Set the collection variable **apiKey** (Brand portal → Developers → API keys), run "Create a shipment" first — it stores orderId and trackingNumber for the other requests. Money is in piasters (1 EGP = 100).`,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-Api-Key', type: 'string' }, { key: 'value', value: '{{apiKey}}', type: 'string' }, { key: 'in', value: 'header', type: 'string' }] },
    variable: [
      { key: 'baseUrl', value: baseUrl },
      { key: 'apiKey', value: 'gt_live_REPLACE_ME' },
      { key: 'publishableKey', value: 'gt_pk_REPLACE_ME' },
      { key: 'websiteOrigin', value: 'https://shop.example.com' },
      { key: 'orderId', value: '' },
      { key: 'trackingNumber', value: '' },
      { key: 'zoneId', value: '' },
    ],
    item,
    ...(missing.length ? { _missingFromOpenApi: missing } : {}),
  };
}

function toItem(op: Op, spec: Json) {
  const params = (spec.parameters as Array<{ name: string; in: string; required?: boolean; description?: string; schema?: Json }> | undefined) ?? [];
  const raw = op.path.replace(/\{(\w+)\}/g, (_, name: string) => op.values?.[name] ?? `:${name}`);
  const query = params
    .filter((p) => p.in === 'query')
    .map((p) => {
      const value = op.values?.[p.name];
      const enumHint = Array.isArray(p.schema?.enum) ? ` One of: ${(p.schema!.enum as unknown[]).join(', ')}.` : '';
      return { key: p.name, value: value ?? '', description: `${p.description ?? ''}${enumHint}`.trim() || undefined, disabled: value === undefined && !p.required };
    });
  const header = [
    ...(op.body ? [{ key: 'Content-Type', value: 'application/json' }] : []),
    ...(op.headers ?? []),
  ];
  const url = `{{baseUrl}}${raw}`;
  const active = query.filter((q) => !q.disabled);
  return {
    name: op.name,
    request: {
      method: op.method.toUpperCase(),
      description: String(spec.summary || op.name),
      header,
      ...(op.auth ? { auth: { type: 'noauth' } } : {}),
      ...(op.body ? { body: { mode: 'raw', raw: JSON.stringify(op.body, null, 2), options: { raw: { language: 'json' } } } } : {}),
      url: {
        raw: `${url}${active.length ? `?${active.map((q) => `${q.key}=${q.value}`).join('&')}` : ''}`,
        host: ['{{baseUrl}}'],
        path: raw.split('/').filter(Boolean),
        ...(query.length ? { query } : {}),
      },
    },
    ...(op.test ? { event: [{ listen: 'test', script: { type: 'text/javascript', exec: op.test } }] } : {}),
  };
}
