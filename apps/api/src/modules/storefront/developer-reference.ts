import { WEBHOOK_EVENTS, type WebhookEvent } from '@goturtle/shared';
import { IDEMPOTENCY_HEADER, IDEMPOTENCY_REPLAYED_HEADER } from '../orders/idempotency.service';
import { SIGNATURE_HEADER, SIGNATURE_TOLERANCE_SECONDS } from '../webhooks/signature';
import { MAX_DELIVERY_ATTEMPTS, RETRY_BACKOFF_SECONDS } from '../webhooks/webhook-dispatcher.service';

/**
 * The integrator-facing reference served at GET /developers/reference and
 * rendered by the Brand portal. It lives next to the code it describes: the
 * e2e suite compares every webhook example with a payload the API really
 * produced, so the documentation cannot drift from the implementation.
 *
 * Example values are illustrative (no real customer data); their shape is what
 * the e2e suite checks against real deliveries.
 */

/** The order snapshot carried by every `order.*` event (see WebhooksListener.orderSnapshot). */
const orderSnapshot = (over: Record<string, unknown>) => ({
  orderId: '0mivz2k9t0b1r4h7q2x8c5n3a',
  trackingNumber: 'GT4829150376',
  brandReference: '1042',
  externalId: null,
  status: 'CREATED',
  previousStatus: null,
  reason: null,
  paymentMethod: 'COD',
  codAmountCents: 45000,
  collectCents: 45000,
  collectedCents: 0,
  totalFeesCents: 6954,
  attempts: 0,
  deliveredAt: null,
  returnedAt: null,
  cancelledAt: null,
  hero: null,
  trackingUrl: 'https://goturtle.example.com/t/GT4829150376',
  updatedAt: '2026-12-09T09:14:07.412Z',
  ...over,
});

const envelope = (event: WebhookEvent | 'ping', createdAt: string, data: Record<string, unknown>) => ({ id: 'evt_0mivz2kb10c8m2p6y4d1s9w7f', event, createdAt, data });

export interface WebhookEventDoc {
  event: WebhookEvent | 'ping';
  when: { en: string; ar: string };
  example: ReturnType<typeof envelope>;
}

export const WEBHOOK_EVENT_DOCS: WebhookEventDoc[] = [
  {
    event: 'order.created',
    when: { en: 'A shipment was created (API, portal, bulk upload or a store connector).', ar: 'تم إنشاء شحنة (من الـ API أو البوابة أو الرفع بالجملة أو ربط متجر).' },
    example: envelope('order.created', '2026-12-09T09:14:07.412Z', { ...orderSnapshot({}), source: 'API' }),
  },
  {
    event: 'order.status_changed',
    when: { en: 'Every status change. Subscribe to this one event if you mirror the status in your system.', ar: 'مع كل تغيير في الحالة. اشترك في الحدث ده لو بتعكس الحالة في نظامك.' },
    example: envelope('order.status_changed', '2026-12-09T13:02:44.108Z', orderSnapshot({ status: 'OUT_FOR_DELIVERY', previousStatus: 'ASSIGNED', hero: { firstName: 'Ahmed' }, updatedAt: '2026-12-09T13:02:44.108Z' })),
  },
  {
    event: 'order.picked_up',
    when: { en: 'A hero collected the parcel from your pickup location.', ar: 'المندوب استلم الشحنة من مكان الاستلام بتاعك.' },
    example: envelope('order.picked_up', '2026-12-09T10:31:19.004Z', orderSnapshot({ status: 'PICKED_UP', previousStatus: 'PICKUP_ASSIGNED', hero: { firstName: 'Ahmed' }, updatedAt: '2026-12-09T10:31:19.004Z' })),
  },
  {
    event: 'order.out_for_delivery',
    when: { en: 'The parcel left the hub with a hero and is on its way to the customer.', ar: 'الشحنة خرجت مع المندوب وفي طريقها للعميل.' },
    example: envelope('order.out_for_delivery', '2026-12-09T13:02:44.108Z', orderSnapshot({ status: 'OUT_FOR_DELIVERY', previousStatus: 'ASSIGNED', hero: { firstName: 'Ahmed' }, updatedAt: '2026-12-09T13:02:44.108Z' })),
  },
  {
    event: 'order.delivered',
    when: { en: 'Delivered. `collectedCents` is the cash the hero actually collected.', ar: 'تم التوصيل. `collectedCents` هو المبلغ اللي المندوب حصّله فعلاً.' },
    example: envelope(
      'order.delivered',
      '2026-12-09T14:47:53.660Z',
      orderSnapshot({ status: 'DELIVERED', previousStatus: 'OUT_FOR_DELIVERY', collectedCents: 45000, attempts: 1, deliveredAt: '2026-12-09T14:47:53.000Z', hero: { firstName: 'Ahmed' }, updatedAt: '2026-12-09T14:47:53.660Z' }),
    ),
  },
  {
    event: 'order.failed_attempt',
    when: { en: 'A delivery attempt failed. `reason` is a machine code such as CUSTOMER_UNREACHABLE; GoTurtle retries automatically.', ar: 'محاولة توصيل فشلت. `reason` كود زي CUSTOMER_UNREACHABLE، و GoTurtle بتعيد المحاولة تلقائياً.' },
    example: envelope(
      'order.failed_attempt',
      '2026-12-09T14:20:11.250Z',
      orderSnapshot({ status: 'FAILED_ATTEMPT', previousStatus: 'OUT_FOR_DELIVERY', reason: 'CUSTOMER_UNREACHABLE', attempts: 1, hero: { firstName: 'Ahmed' }, updatedAt: '2026-12-09T14:20:11.250Z' }),
    ),
  },
  {
    event: 'order.returned',
    when: { en: 'The parcel is back at your pickup location (return to origin).', ar: 'الشحنة رجعت لمكان الاستلام بتاعك (مرتجع).' },
    example: envelope(
      'order.returned',
      '2026-12-11T11:05:30.900Z',
      orderSnapshot({ status: 'RETURNED', previousStatus: 'RETURN_OUT', attempts: 3, returnedAt: '2026-12-11T11:05:30.000Z', hero: { firstName: 'Ahmed' }, updatedAt: '2026-12-11T11:05:30.900Z' }),
    ),
  },
  {
    event: 'order.cancelled',
    when: { en: 'The shipment was cancelled before pickup (by you, the API or GoTurtle).', ar: 'الشحنة اتلغت قبل الاستلام (منك أو من الـ API أو من GoTurtle).' },
    example: envelope(
      'order.cancelled',
      '2026-12-09T09:40:02.300Z',
      orderSnapshot({ status: 'CANCELLED', previousStatus: 'CREATED', reason: 'CANCELLED_BY_BRAND', cancelledAt: '2026-12-09T09:40:02.000Z', updatedAt: '2026-12-09T09:40:02.300Z' }),
    ),
  },
  {
    event: 'pickup.completed',
    when: { en: 'A pickup visit finished; `pickedCount` parcels were collected.', ar: 'زيارة الاستلام خلصت، واتاخد `pickedCount` شحنة.' },
    example: envelope('pickup.completed', '2026-12-09T10:35:00.120Z', {
      pickupId: '0mivz31c40d9t5k2j8b6v1q4z',
      code: 'PU-000128',
      status: 'COMPLETED',
      scheduledDate: '2026-12-09',
      expectedCount: 6,
      pickedCount: 6,
      location: { id: '0mivyz8a70f3n6r1c5x2m9h4k', name: 'Main warehouse' },
      completedAt: '2026-12-09T10:35:00.000Z',
      hero: { firstName: 'Ahmed' },
    }),
  },
  {
    event: 'settlement.paid',
    when: { en: 'A settlement was paid out to you. Amounts are in piasters.', ar: 'تم تحويل تسوية ليك. المبالغ بالقرش.' },
    example: envelope('settlement.paid', '2026-12-10T12:00:03.480Z', {
      settlementId: '0mivz4f2h0a6w3e9u7i5o1p8l',
      code: 'ST-000045',
      periodStart: '2026-12-01T22:00:00.000Z',
      periodEnd: '2026-12-08T21:59:59.999Z',
      ordersCount: 38,
      codCollectedCents: 1845000,
      feesCents: 264252,
      adjustmentsCents: 0,
      netPayableCents: 1580748,
      method: 'BANK_TRANSFER',
      paymentReference: 'TRX-88213',
      invoiceNumber: 'INV-2026-000045',
      paidAt: '2026-12-10T12:00:03.000Z',
    }),
  },
  {
    event: 'ping',
    when: { en: 'Sent by the "Send test" button to check that your endpoint answers and verifies signatures.', ar: 'بيتبعت من زرار "إرسال تجربة" عشان تتأكد إن الـ endpoint بيرد وبيتحقق من التوقيع.' },
    example: envelope('ping', '2026-12-09T09:00:00.000Z', { endpointId: '0mivz5t7b0k2d8g4s6a1f3j9h', url: 'https://shop.example.com/webhooks/goturtle', message: 'GoTurtle webhook test' }),
  },
];

export interface ErrorCodeDoc {
  code: string;
  status: number;
  meaning: { en: string; ar: string };
  /** What an integration should do. */
  action: 'fix' | 'retry' | 'auth' | 'ignore';
}

export const ERROR_CODE_DOCS: ErrorCodeDoc[] = [
  { code: '(none) 400 validation', status: 400, action: 'fix', meaning: { en: 'A field is missing or has the wrong type; `message` lists every problem.', ar: 'حقل ناقص أو نوعه غلط؛ `message` فيها كل المشاكل.' } },
  { code: 'INVALID_PHONE', status: 400, action: 'fix', meaning: { en: 'Not an Egyptian mobile number (01XXXXXXXXX). `details.field` names the field.', ar: 'الرقم مش موبايل مصري (01XXXXXXXXX). `details.field` فيها اسم الحقل.' } },
  { code: 'INVALID_ADDRESS', status: 400, action: 'fix', meaning: { en: 'The address line is shorter than 5 characters.', ar: 'سطر العنوان أقل من ٥ حروف.' } },
  { code: 'INVALID_RECIPIENT', status: 400, action: 'fix', meaning: { en: 'The recipient name is missing.', ar: 'اسم المستلم ناقص.' } },
  { code: 'ZONE_NOT_DETECTED', status: 422, action: 'fix', meaning: { en: 'The area could not be recognised from the address. Add the district name or send `address.zoneId`.', ar: 'ماقدرناش نحدد المنطقة من العنوان. ضيف اسم الحي أو ابعت `address.zoneId`.' } },
  { code: 'INVALID_ZONE', status: 422, action: 'fix', meaning: { en: '`address.zoneId` does not exist.', ar: '`address.zoneId` مش موجود.' } },
  { code: 'ZONE_INACTIVE', status: 422, action: 'fix', meaning: { en: 'GoTurtle does not deliver to this area at the moment.', ar: 'GoTurtle مش بتوصّل للمنطقة دي حالياً.' } },
  { code: 'INVALID_COD', status: 422, action: 'fix', meaning: { en: 'COD amount out of range, or a prepaid order with a COD amount.', ar: 'مبلغ التحصيل خارج الحدود، أو طلب مدفوع مسبقاً ومعاه مبلغ تحصيل.' } },
  { code: 'INVALID_DATE', status: 422, action: 'fix', meaning: { en: '`scheduledDate` is in the past or more than 30 days ahead.', ar: '`scheduledDate` في الماضي أو بعد أكتر من ٣٠ يوم.' } },
  { code: 'NO_PICKUP_LOCATION', status: 422, action: 'fix', meaning: { en: 'The brand has no pickup location yet — add one in the Brand portal.', ar: 'البراند ملوش مكان استلام — ضيف واحد من بوابة التاجر.' } },
  { code: 'DUPLICATE_REFERENCE', status: 409, action: 'ignore', meaning: { en: '`brandReference` already exists for this brand. `details` carries the existing orderId and trackingNumber.', ar: '`brandReference` موجود قبل كده. `details` فيها رقم الطلب ورقم التتبع الموجودين.' } },
  { code: 'IDEMPOTENCY_KEY_REUSED', status: 422, action: 'fix', meaning: { en: `The ${IDEMPOTENCY_HEADER} was already used with a different body. Use a new key for a different order.`, ar: `الـ ${IDEMPOTENCY_HEADER} اتستخدم قبل كده مع بيانات مختلفة. استخدم مفتاح جديد لطلب مختلف.` } },
  { code: 'IDEMPOTENCY_IN_PROGRESS', status: 409, action: 'retry', meaning: { en: 'The first request with this key is still running. Retry in a few seconds.', ar: 'أول طلب بالمفتاح ده لسه شغال. جرّب تاني بعد ثواني.' } },
  { code: 'NOT_CANCELLABLE', status: 409, action: 'ignore', meaning: { en: 'Only shipments that were not picked up yet can be cancelled through the API.', ar: 'الإلغاء من الـ API للشحنات اللي لسه ماتستلمتش بس.' } },
  { code: 'BRAND_INACTIVE', status: 422, action: 'auth', meaning: { en: 'The brand account is pending review or suspended.', ar: 'حساب البراند قيد المراجعة أو موقوف.' } },
  { code: 'NOT_FOUND', status: 404, action: 'fix', meaning: { en: 'No such record for this brand (ids of other brands also answer 404).', ar: 'مفيش سجل بالرقم ده للبراند (وأرقام البراندات التانية برضه بترجع 404).' } },
  { code: '(none) 401', status: 401, action: 'auth', meaning: { en: 'Missing, invalid, revoked or expired API key.', ar: 'مفتاح الـ API ناقص أو غلط أو ملغي أو منتهي.' } },
  { code: '(none) 403', status: 403, action: 'auth', meaning: { en: 'The key does not have the scope this endpoint needs (`message` names it).', ar: 'المفتاح معندوش الصلاحية المطلوبة (`message` فيها اسمها).' } },
  { code: '(none) 429', status: 429, action: 'retry', meaning: { en: 'Too many requests (600 per minute per IP by default). Back off and retry.', ar: 'طلبات كتير (٦٠٠ في الدقيقة لكل IP افتراضياً). استنى وجرّب تاني.' } },
  { code: 'RETRY', status: 503, action: 'retry', meaning: { en: 'The system was busy. Retry with the same Idempotency-Key.', ar: 'السيستم كان مشغول. جرّب تاني بنفس الـ Idempotency-Key.' } },
  { code: 'PUBLISHABLE_KEY_INVALID', status: 401, action: 'fix', meaning: { en: 'Widgets: unknown or revoked publishable key (or a secret key was used by mistake).', ar: 'الويدجت: مفتاح النشر غلط أو ملغي (أو استخدمت مفتاح سري بالغلط).' } },
  { code: 'ORIGIN_NOT_ALLOWED', status: 403, action: 'fix', meaning: { en: 'Widgets: the website is not in the publishable key\'s allowed list.', ar: 'الويدجت: الموقع مش في قائمة المواقع المسموحة للمفتاح.' } },
  { code: 'RATE_LIMITED', status: 429, action: 'retry', meaning: { en: 'Widgets: the publishable key used up its per-minute budget (`Retry-After` header).', ar: 'الويدجت: المفتاح استهلك حد الدقيقة (`Retry-After`).' } },
];

export function developerReference() {
  return {
    authentication: { header: 'X-Api-Key', alternative: 'Authorization: Bearer gt_live_…', keyPrefix: 'gt_live_', publishableKeyPrefix: 'gt_pk_' },
    money: { unit: 'piasters', note: 'Every `…Cents` field is an integer number of piasters (1 EGP = 100).' },
    idempotency: {
      header: IDEMPOTENCY_HEADER,
      replayedHeader: IDEMPOTENCY_REPLAYED_HEADER,
      appliesTo: ['POST /api/v1/orders'],
      retentionDays: 30,
      maxLength: 120,
    },
    webhooks: {
      signatureHeader: SIGNATURE_HEADER,
      eventHeader: 'X-GoTurtle-Event',
      deliveryHeader: 'X-GoTurtle-Delivery',
      signedPayload: '`${t}.${rawBody}` with HMAC-SHA256 and the endpoint secret, hex encoded',
      toleranceSeconds: SIGNATURE_TOLERANCE_SECONDS,
      timeoutSeconds: 10,
      retryAfterSeconds: RETRY_BACKOFF_SECONDS,
      maxAttempts: MAX_DELIVERY_ATTEMPTS,
      events: WEBHOOK_EVENT_DOCS,
      subscribable: WEBHOOK_EVENTS,
    },
    errors: {
      envelope: { statusCode: 409, error: 'CONFLICT', message: 'An order with reference "1042" already exists for this brand', code: 'DUPLICATE_REFERENCE', details: { orderId: '0mivz2k9t0b1r4h7q2x8c5n3a', trackingNumber: 'GT4829150376' }, path: '/api/v1/orders', timestamp: '2026-12-09T09:14:09.020Z' },
      codes: ERROR_CODE_DOCS,
    },
    sandbox: { available: false, note: 'There is no separate test mode: use a test brand account and cancel the shipments you create.' },
  };
}
