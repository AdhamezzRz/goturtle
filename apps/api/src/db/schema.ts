/**
 * GoTurtle Logistics ERP — data model (MySQL 8 / MariaDB 10.6+).
 *
 * Conventions
 *  - Money: INT piasters (1 EGP = 100), columns suffixed `Cents`. Never floats.
 *  - Weight in grams, distance in km, durations in minutes.
 *  - Timestamps: DATETIME(3) in UTC. Business days use Africa/Cairo.
 *  - Enums come straight from @goturtle/shared, so web, API and DB share one source of truth.
 *  - Table names snake_case; column names are the camelCase property names.
 */
import {
  AdjustmentType, ActorType, BrandStatus, CourierAvailability, CourierStatus, DeliveryStatus,
  DocumentStatus, DocumentType, EmploymentType, FailureReason, FeesPayer, HandoverMethod,
  HandoverStatus, IntegrationProvider, IntegrationStatus, LedgerAccountType, LedgerTxKind, Locale,
  NotificationChannel, NotificationStatus, OrderSource, OrderStatus, OrderType, OtpPurpose,
  PaymentMethod, PayoutMethod, PayoutStatus, PickupStatus, PricingTier, RunsheetStatus,
  ServiceLevel, SettlementCycle, SettlementStatus, ShiftStatus, TicketCategory, TicketPriority,
  TicketStatus, UserRole, UserStatus, VehicleType,
  AddressSource, AdvanceStatus, AdvanceType, AttemptDisputeStatus, CallStatus, ClaimStatus, ClaimType,
  CollectionMethod, CollectionStatus, ConfirmationStatus, InboundIntent, WeightDisputeStatus,
} from '@goturtle/shared';
import {
  boolean, date, double, index, int, mysqlEnum, mysqlTable, primaryKey, text, uniqueIndex, varchar,
  type AnyMySqlColumn,
} from 'drizzle-orm/mysql-core';
import { cents, createdAt, id, jsonOf, ref, ts, updatedAt } from './columns';

// ---------------------------------------------------------------------------
//  Identity & access
// ---------------------------------------------------------------------------

export const users = mysqlTable(
  'users',
  {
    id: id(),
    name: varchar({ length: 120 }).notNull(),
    email: varchar({ length: 191 }).unique(),
    phone: varchar({ length: 20 }).notNull().unique(), // E.164 +201XXXXXXXXX
    passwordHash: varchar({ length: 100 }).notNull(),
    role: mysqlEnum(UserRole).notNull(),
    status: mysqlEnum(UserStatus).notNull().default('ACTIVE'),
    locale: mysqlEnum(Locale).notNull().default('ar'),
    avatarUrl: varchar({ length: 500 }),
    brandId: ref().references((): AnyMySqlColumn => brands.id),
    hubId: ref().references((): AnyMySqlColumn => hubs.id),
    lastLoginAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('users_role_idx').on(t.role), index('users_brand_idx').on(t.brandId)],
);

export const refreshTokens = mysqlTable(
  'refresh_tokens',
  {
    id: id(),
    userId: ref().notNull().references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: varchar({ length: 64 }).notNull().unique(),
    family: varchar({ length: 32 }).notNull(), // reuse of a rotated token revokes the whole family
    expiresAt: ts().notNull(),
    revokedAt: ts(),
    userAgent: varchar({ length: 300 }),
    ip: varchar({ length: 64 }),
    createdAt: createdAt(),
  },
  (t) => [index('rt_user_idx').on(t.userId), index('rt_family_idx').on(t.family)],
);

export const apiKeys = mysqlTable(
  'api_keys',
  {
    id: id(),
    brandId: ref().notNull().references((): AnyMySqlColumn => brands.id, { onDelete: 'cascade' }),
    name: varchar({ length: 120 }).notNull(),
    prefix: varchar({ length: 24 }).notNull().unique(), // shown in UI, e.g. gt_live_ab12cd
    keyHash: varchar({ length: 64 }).notNull().unique(), // sha256 of the full key
    scopes: jsonOf<string[]>().notNull(),
    lastUsedAt: ts(),
    revokedAt: ts(),
    createdById: ref(),
    createdAt: createdAt(),
  },
  (t) => [index('apikey_brand_idx').on(t.brandId)],
);

export const otpCodes = mysqlTable(
  'otp_codes',
  {
    id: id(),
    phone: varchar({ length: 20 }).notNull(),
    purpose: mysqlEnum(OtpPurpose).notNull(),
    codeHash: varchar({ length: 64 }).notNull(),
    orderId: ref(),
    attempts: int().notNull().default(0),
    expiresAt: ts().notNull(),
    consumedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('otp_phone_idx').on(t.phone, t.purpose), index('otp_order_idx').on(t.orderId)],
);

export const auditLogs = mysqlTable(
  'audit_logs',
  {
    id: id(),
    actorId: ref().references(() => users.id, { onDelete: 'set null' }),
    actorType: mysqlEnum(ActorType).notNull(),
    action: varchar({ length: 100 }).notNull(), // order.cancel, payout.approve …
    entity: varchar({ length: 60 }).notNull(),
    entityId: varchar({ length: 64 }),
    before: jsonOf<unknown>(),
    after: jsonOf<unknown>(),
    ip: varchar({ length: 64 }),
    userAgent: varchar({ length: 300 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_entity_idx').on(t.entity, t.entityId),
    index('audit_actor_idx').on(t.actorId),
    index('audit_created_idx').on(t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
//  Geography & network
// ---------------------------------------------------------------------------

export const governorates = mysqlTable('governorates', {
  id: id(),
  code: varchar({ length: 10 }).notNull().unique(), // CAI, GIZ, QAL
  nameEn: varchar({ length: 100 }).notNull(),
  nameAr: varchar({ length: 100 }).notNull(),
});

export const cities = mysqlTable('cities', {
  id: id(),
  governorateId: ref().notNull().references(() => governorates.id),
  code: varchar({ length: 20 }).notNull().unique(),
  nameEn: varchar({ length: 100 }).notNull(),
  nameAr: varchar({ length: 100 }).notNull(),
});

export type GeoPolygon = { type: 'Polygon'; coordinates: Array<Array<[number, number]>> };

export const hubs = mysqlTable('hubs', {
  id: id(),
  code: varchar({ length: 20 }).notNull().unique(),
  name: varchar({ length: 120 }).notNull(),
  nameAr: varchar({ length: 120 }),
  address: varchar({ length: 300 }).notNull(),
  lat: double().notNull(),
  lng: double().notNull(),
  phone: varchar({ length: 20 }),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const zones = mysqlTable(
  'zones',
  {
    id: id(),
    code: varchar({ length: 30 }).notNull().unique(), // CAI-NASR
    nameEn: varchar({ length: 100 }).notNull(),
    nameAr: varchar({ length: 100 }).notNull(),
    cityId: ref().notNull().references(() => cities.id),
    hubId: ref().references(() => hubs.id),
    tier: mysqlEnum(PricingTier).notNull().default('A'),
    keywords: jsonOf<string[]>().notNull(), // en / ar / franco aliases for the address parser
    polygon: jsonOf<GeoPolygon | null>(),
    centerLat: double().notNull(),
    centerLng: double().notNull(),
    isActive: boolean().notNull().default(true),
    slaHours: int().notNull().default(24),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('zones_city_idx').on(t.cityId), index('zones_hub_idx').on(t.hubId)],
);

// ---------------------------------------------------------------------------
//  Brands (merchants) & pricing
// ---------------------------------------------------------------------------

export const pricingPlans = mysqlTable('pricing_plans', {
  id: id(),
  name: varchar({ length: 120 }).notNull(),
  description: varchar({ length: 500 }),
  isDefault: boolean().notNull().default(false),
  codFeeBp: int().notNull().default(100), // basis points of COD (100 = 1%)
  codFeeMinCents: cents(),
  includedWeightGrams: int().notNull().default(3000),
  extraKgCents: int().notNull().default(500),
  returnFeeBp: int().notNull().default(5000), // % of shipping fee on RTO
  exchangeFeeCents: cents(),
  insuranceBp: int().notNull().default(0),
  vatBp: int().notNull().default(1400), // Egypt VAT 14%
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const pricingRules = mysqlTable(
  'pricing_rules',
  {
    id: id(),
    planId: ref().notNull().references(() => pricingPlans.id, { onDelete: 'cascade' }),
    tier: mysqlEnum(PricingTier).notNull(),
    serviceLevel: mysqlEnum(ServiceLevel).notNull(),
    baseFeeCents: int().notNull(),
  },
  (t) => [uniqueIndex('pricing_rule_uq').on(t.planId, t.tier, t.serviceLevel)],
);

export type PayoutDetails = {
  bankName?: string;
  iban?: string;
  accountName?: string;
  accountNumber?: string;
  instapayAddress?: string;
  walletPhone?: string;
};

export const brands = mysqlTable(
  'brands',
  {
    id: id(),
    code: varchar({ length: 12 }).notNull().unique(), // printed on labels
    name: varchar({ length: 150 }).notNull(),
    legalName: varchar({ length: 200 }),
    commercialRegNo: varchar({ length: 50 }),
    taxId: varchar({ length: 50 }),
    industry: varchar({ length: 80 }),
    logoUrl: varchar({ length: 500 }),
    website: varchar({ length: 300 }),
    email: varchar({ length: 191 }),
    phone: varchar({ length: 20 }).notNull(),
    status: mysqlEnum(BrandStatus).notNull().default('PENDING'),
    pricingPlanId: ref().references(() => pricingPlans.id),
    settlementCycle: mysqlEnum(SettlementCycle).notNull().default('WEEKLY'),
    payoutMethod: mysqlEnum(PayoutMethod).notNull().default('BANK_TRANSFER'),
    payoutDetails: jsonOf<PayoutDetails | null>(),
    allowOpenPackage: boolean().notNull().default(false),
    defaultFeesPaidBy: mysqlEnum(FeesPayer).notNull().default('BRAND'),
    accountManagerId: ref().references((): AnyMySqlColumn => users.id),
    notes: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('brands_status_idx').on(t.status)],
);

export const brandLocations = mysqlTable(
  'brand_locations',
  {
    id: id(),
    brandId: ref().notNull().references(() => brands.id, { onDelete: 'cascade' }),
    name: varchar({ length: 120 }).notNull(),
    contactName: varchar({ length: 120 }).notNull(),
    phone: varchar({ length: 20 }).notNull(),
    addressLine: varchar({ length: 500 }).notNull(),
    zoneId: ref().notNull().references(() => zones.id),
    lat: double(),
    lng: double(),
    isDefault: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('bl_brand_idx').on(t.brandId)],
);

// ---------------------------------------------------------------------------
//  Customers (consignees)
// ---------------------------------------------------------------------------

export const customers = mysqlTable('customers', {
  id: id(),
  phone: varchar({ length: 20 }).notNull().unique(),
  name: varchar({ length: 150 }).notNull(),
  email: varchar({ length: 191 }),
  altPhone: varchar({ length: 20 }),
  totalOrders: int().notNull().default(0),
  deliveredOrders: int().notNull().default(0),
  refusedOrders: int().notNull().default(0),
  reliabilityScore: int().notNull().default(80), // 0..100
  isBlocked: boolean().notNull().default(false),
  blockedReason: varchar({ length: 300 }),
  blockedAt: ts(),
  /** Network rule: COD not allowed for this phone — the brand must collect online first. */
  requirePrepayment: boolean().notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
//  Delivery heroes (couriers)
// ---------------------------------------------------------------------------

export const couriers = mysqlTable(
  'couriers',
  {
    id: id(),
    userId: ref().notNull().unique().references(() => users.id, { onDelete: 'cascade' }),
    code: varchar({ length: 20 }).notNull().unique(), // HR-00042
    employmentType: mysqlEnum(EmploymentType).notNull().default('FREELANCE'),
    status: mysqlEnum(CourierStatus).notNull().default('PENDING_ONBOARDING'),
    availability: mysqlEnum(CourierAvailability).notNull().default('OFFLINE'),
    nationalId: varchar({ length: 14 }).unique(), // Egyptian national ID = 14 digits
    dateOfBirth: date({ mode: 'string' }),
    vehicleType: mysqlEnum(VehicleType).notNull().default('MOTORCYCLE'),
    vehiclePlate: varchar({ length: 20 }),
    licenseNumber: varchar({ length: 40 }),
    licenseExpiry: date({ mode: 'string' }),
    homeHubId: ref().references(() => hubs.id),

    perDeliveryRateCents: int().notNull().default(2000),
    perPickupRateCents: int().notNull().default(500),
    failedAttemptRateCents: int().notNull().default(500),
    hourlyRateCents: cents(),
    monthlySalaryCents: cents(),

    cashLimitCents: int().notNull().default(500000), // 5,000 EGP custody cap
    cashOnHandCents: cents(), // cached custody balance (ledger is the source of truth)
    maxActiveOrders: int().notNull().default(30),

    rating: double().notNull().default(5),
    ratingCount: int().notNull().default(0),
    xp: int().notNull().default(0),
    streakDays: int().notNull().default(0),

    lastLat: double(),
    lastLng: double(),
    lastSeenAt: ts(),
    walletPhone: varchar({ length: 20 }),
    bankDetails: jsonOf<PayoutDetails | null>(),
    emergencyContact: jsonOf<{ name: string; phone: string; relation?: string } | null>(),
    joinedAt: createdAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('couriers_status_idx').on(t.status, t.availability)],
);

export const courierZones = mysqlTable(
  'courier_zones',
  {
    courierId: ref().notNull().references(() => couriers.id, { onDelete: 'cascade' }),
    zoneId: ref().notNull().references(() => zones.id, { onDelete: 'cascade' }),
    isPrimary: boolean().notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.courierId, t.zoneId] })],
);

export const courierDocuments = mysqlTable(
  'courier_documents',
  {
    id: id(),
    courierId: ref().notNull().references(() => couriers.id, { onDelete: 'cascade' }),
    type: mysqlEnum(DocumentType).notNull(),
    url: varchar({ length: 500 }).notNull(),
    status: mysqlEnum(DocumentStatus).notNull().default('PENDING'),
    expiresAt: ts(),
    reviewedById: ref(),
    reviewNote: varchar({ length: 500 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('cdoc_courier_idx').on(t.courierId)],
);

export const courierLocations = mysqlTable(
  'courier_locations',
  {
    id: id(),
    courierId: ref().notNull().references(() => couriers.id, { onDelete: 'cascade' }),
    lat: double().notNull(),
    lng: double().notNull(),
    accuracy: double(),
    speed: double(),
    heading: double(),
    battery: int(),
    recordedAt: createdAt(),
  },
  (t) => [index('cloc_courier_time_idx').on(t.courierId, t.recordedAt)],
);

// ---------------------------------------------------------------------------
//  First mile: pickups
// ---------------------------------------------------------------------------

export const pickups = mysqlTable(
  'pickups',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    brandId: ref().notNull().references(() => brands.id),
    locationId: ref().notNull().references(() => brandLocations.id),
    courierId: ref().references(() => couriers.id),
    status: mysqlEnum(PickupStatus).notNull().default('REQUESTED'),
    scheduledDate: date({ mode: 'string' }).notNull(), // YYYY-MM-DD (Cairo)
    timeWindow: varchar({ length: 20 }), // "10:00-14:00"
    expectedCount: int().notNull().default(0),
    pickedCount: int().notNull().default(0),
    notes: varchar({ length: 1000 }),
    failureNote: varchar({ length: 1000 }),
    startedAt: ts(),
    completedAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('pickups_status_date_idx').on(t.status, t.scheduledDate), index('pickups_courier_idx').on(t.courierId)],
);

// ---------------------------------------------------------------------------
//  Last mile: runsheets (daily manifests)
// ---------------------------------------------------------------------------

export type RouteStopJson = { orderId: string; seq: number; lat: number; lng: number; etaMinutes: number; legKm: number };

export const runsheets = mysqlTable(
  'runsheets',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    courierId: ref().notNull().references(() => couriers.id),
    hubId: ref().references(() => hubs.id),
    date: date({ mode: 'string' }).notNull(),
    status: mysqlEnum(RunsheetStatus).notNull().default('DRAFT'),
    route: jsonOf<RouteStopJson[] | null>(),
    totalDistanceKm: double(),
    totalMinutes: int(),
    expectedCodCents: cents(),
    collectedCents: cents(),
    dispatchedAt: ts(),
    startedAt: ts(),
    completedAt: ts(),
    closedAt: ts(),
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('rs_courier_date_idx').on(t.courierId, t.date), index('rs_status_idx').on(t.status)],
);

// ---------------------------------------------------------------------------
//  Cash custody (COD handed back by heroes)
// ---------------------------------------------------------------------------

export const cashHandovers = mysqlTable(
  'cash_handovers',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    courierId: ref().notNull().references(() => couriers.id),
    hubId: ref().references(() => hubs.id),
    method: mysqlEnum(HandoverMethod).notNull(),
    declaredCents: int().notNull(), // what the hero says they handed over
    receivedCents: cents(), // what finance confirmed
    varianceCents: int().notNull().default(0), // received - declared (negative = shortage)
    reference: varchar({ length: 120 }),
    proofUrl: varchar({ length: 500 }),
    status: mysqlEnum(HandoverStatus).notNull().default('PENDING'),
    notes: varchar({ length: 1000 }),
    receivedById: ref(),
    confirmedAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('ch_courier_status_idx').on(t.courierId, t.status)],
);

// ---------------------------------------------------------------------------
//  Brand settlements & hero payroll
// ---------------------------------------------------------------------------

export const settlements = mysqlTable(
  'settlements',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    brandId: ref().notNull().references(() => brands.id),
    periodStart: ts().notNull(),
    periodEnd: ts().notNull(),
    ordersCount: int().notNull().default(0),
    codCollectedCents: cents(),
    feesCents: cents(), // incl. VAT
    vatCents: cents(),
    adjustmentsCents: cents(),
    netPayableCents: cents(), // cod - fees + adjustments (negative = brand owes us)
    status: mysqlEnum(SettlementStatus).notNull().default('DRAFT'),
    method: mysqlEnum(PayoutMethod),
    paymentReference: varchar({ length: 120 }),
    invoiceNumber: varchar({ length: 40 }).unique(),
    etaInvoiceUuid: varchar({ length: 100 }), // Egyptian Tax Authority e-invoice (integration hook)
    approvedById: ref(),
    approvedAt: ts(),
    paidAt: ts(),
    notes: varchar({ length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('settle_brand_status_idx').on(t.brandId, t.status)],
);

export const courierPayouts = mysqlTable(
  'courier_payouts',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    courierId: ref().notNull().references(() => couriers.id),
    periodStart: ts().notNull(),
    periodEnd: ts().notNull(),
    deliveriesCount: int().notNull().default(0),
    pickupsCount: int().notNull().default(0),
    failedAttemptsCount: int().notNull().default(0),
    workedMinutes: int().notNull().default(0),
    deliveryEarningsCents: cents(),
    hourlyEarningsCents: cents(),
    salaryCents: cents(),
    bonusesCents: cents(),
    deductionsCents: cents(), // penalties + shortages + advances
    netCents: cents(),
    status: mysqlEnum(PayoutStatus).notNull().default('DRAFT'),
    method: mysqlEnum(PayoutMethod),
    paymentReference: varchar({ length: 120 }),
    approvedById: ref(),
    paidAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('cpay_courier_status_idx').on(t.courierId, t.status)],
);

// ---------------------------------------------------------------------------
//  Orders (shipments)
// ---------------------------------------------------------------------------

export const orders = mysqlTable(
  'orders',
  {
    id: id(),
    trackingNumber: varchar({ length: 16 }).notNull().unique(),
    brandId: ref().notNull().references(() => brands.id),
    brandReference: varchar({ length: 100 }), // merchant's own order number
    type: mysqlEnum(OrderType).notNull().default('DELIVERY'),
    serviceLevel: mysqlEnum(ServiceLevel).notNull().default('STANDARD'),
    status: mysqlEnum(OrderStatus).notNull().default('CREATED'),
    source: mysqlEnum(OrderSource).notNull().default('PORTAL'),

    customerId: ref().notNull().references(() => customers.id),
    recipientName: varchar({ length: 150 }).notNull(),
    recipientPhone: varchar({ length: 20 }).notNull(),
    recipientAltPhone: varchar({ length: 20 }),
    addressLine: varchar({ length: 500 }).notNull(),
    building: varchar({ length: 50 }),
    floor: varchar({ length: 20 }),
    apartment: varchar({ length: 20 }),
    landmark: varchar({ length: 200 }),
    zoneId: ref().notNull().references(() => zones.id),
    lat: double(),
    lng: double(),

    pickupLocationId: ref().references(() => brandLocations.id),
    hubId: ref().references(() => hubs.id),
    pickupId: ref().references(() => pickups.id),
    runsheetId: ref().references(() => runsheets.id),
    routeSequence: int(),
    courierId: ref().references(() => couriers.id),

    packageDescription: varchar({ length: 500 }),
    itemsCount: int().notNull().default(1),
    weightGrams: int().notNull().default(1000),
    isFragile: boolean().notNull().default(false),
    allowOpening: boolean().notNull().default(false),
    declaredValueCents: cents(),

    paymentMethod: mysqlEnum(PaymentMethod).notNull().default('COD'),
    codAmountCents: cents(), // the brand's COD amount
    collectCents: cents(), // what the hero must collect (COD + fees if recipient pays)
    collectedCents: cents(), // what the hero actually collected
    feesPaidBy: mysqlEnum(FeesPayer).notNull().default('BRAND'),
    shippingFeeCents: cents(),
    codFeeCents: cents(),
    extraFeesCents: cents(), // weight, insurance, exchange, return
    vatCents: cents(),
    totalFeesCents: cents(),

    attempts: int().notNull().default(0),
    maxAttempts: int().notNull().default(3),
    riskScore: int().notNull().default(0), // 0..100 (higher = riskier COD)
    priority: int().notNull().default(0),

    scheduledDate: date({ mode: 'string' }),
    promisedBy: ts(),
    pickedUpAt: ts(),
    outForDeliveryAt: ts(),
    deliveredAt: ts(),
    returnedAt: ts(),
    cancelledAt: ts(),

    deliveryOtpRequired: boolean().notNull().default(false),
    podPhotoUrl: varchar({ length: 500 }),
    podSignatureUrl: varchar({ length: 500 }),
    podReceivedBy: varchar({ length: 150 }),

    rating: int(),
    ratingComment: varchar({ length: 1000 }),

    notes: varchar({ length: 1000 }), // visible to the hero
    internalNotes: varchar({ length: 2000 }),
    tags: jsonOf<string[]>(),

    // RTO shield: customer confirms before dispatch; risky/unconfirmed parcels are held.
    confirmationStatus: mysqlEnum(ConfirmationStatus).notNull().default('NOT_REQUIRED'),
    confirmationRequestedAt: ts(),
    confirmationRespondedAt: ts(),
    confirmationChannel: varchar({ length: 20 }),
    holdReason: varchar({ length: 60 }), // machine code while ON_HOLD (UNCONFIRMED, HIGH_RISK, PREPAY_REQUIRED, …)

    // How the recipient paid at the door (cash vs digital transfer confirmed by finance).
    collectionMethod: mysqlEnum(CollectionMethod),
    collectionStatus: mysqlEnum(CollectionStatus).notNull().default('NOT_APPLICABLE'),
    collectionReference: varchar({ length: 120 }),

    // Hub weighing & re-pricing.
    actualWeightGrams: int(),
    dimensionsCm: jsonOf<{ l: number; w: number; h: number } | null>(),
    weightStatus: mysqlEnum(WeightDisputeStatus).notNull().default('NONE'),
    weightAdjustmentCents: cents(),

    customerAddressId: ref(), // saved address used / created for this order
    orderLinkId: ref(), // created from a social-seller order link
    partnerCarrierId: ref(), // handed to a partner courier (outside our network)
    partnerTrackingNumber: varchar({ length: 60 }),
    handedToPartnerAt: ts(),

    settlementId: ref().references(() => settlements.id),
    cashHandoverId: ref().references(() => cashHandovers.id),
    parentOrderId: ref().references((): AnyMySqlColumn => orders.id),
    externalId: varchar({ length: 100 }), // id in Shopify / WooCommerce
    metadata: jsonOf<Record<string, unknown> | null>(),

    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('orders_brand_ref_uq').on(t.brandId, t.brandReference),
    index('orders_status_idx').on(t.status),
    index('orders_brand_created_idx').on(t.brandId, t.createdAt),
    index('orders_courier_status_idx').on(t.courierId, t.status),
    index('orders_zone_status_idx').on(t.zoneId, t.status),
    index('orders_phone_idx').on(t.recipientPhone),
    index('orders_runsheet_idx').on(t.runsheetId),
    index('orders_pickup_idx').on(t.pickupId),
    index('orders_settlement_idx').on(t.settlementId),
    index('orders_confirmation_idx').on(t.confirmationStatus, t.status),
    index('orders_collection_idx').on(t.collectionStatus),
    index('orders_created_idx').on(t.createdAt),
  ],
);

export const orderEvents = mysqlTable(
  'order_events',
  {
    id: id(),
    orderId: ref().notNull().references(() => orders.id, { onDelete: 'cascade' }),
    status: mysqlEnum(OrderStatus).notNull(),
    fromStatus: mysqlEnum(OrderStatus),
    reason: varchar({ length: 60 }),
    note: varchar({ length: 1000 }),
    actorId: ref(),
    actorType: mysqlEnum(ActorType).notNull(),
    actorName: varchar({ length: 150 }),
    hubId: ref().references(() => hubs.id),
    lat: double(),
    lng: double(),
    isPublic: boolean().notNull().default(true), // shown on the customer tracking timeline
    metadata: jsonOf<Record<string, unknown> | null>(),
    createdAt: createdAt(),
  },
  (t) => [index('oe_order_time_idx').on(t.orderId, t.createdAt)],
);

export const deliveryAttempts = mysqlTable(
  'delivery_attempts',
  {
    id: id(),
    orderId: ref().notNull().references(() => orders.id, { onDelete: 'cascade' }),
    courierId: ref().notNull().references(() => couriers.id),
    attemptNo: int().notNull(),
    success: boolean().notNull(),
    failureReason: mysqlEnum(FailureReason),
    note: varchar({ length: 1000 }),
    lat: double(),
    lng: double(),
    photoUrl: varchar({ length: 500 }),
    /** Hero distance from the destination when reporting the attempt (geofence proof). */
    distanceMeters: int(),
    /** Logged call attempts to the recipient before reporting. */
    callCount: int().notNull().default(0),
    disputeStatus: mysqlEnum(AttemptDisputeStatus).notNull().default('NONE'),
    disputedAt: ts(),
    disputeNote: varchar({ length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [index('da_order_idx').on(t.orderId), index('da_courier_time_idx').on(t.courierId, t.createdAt), index('da_dispute_idx').on(t.disputeStatus)],
);

// ---------------------------------------------------------------------------
//  Shifts & attendance (hourly heroes)
// ---------------------------------------------------------------------------

export const shiftTemplates = mysqlTable('shift_templates', {
  id: id(),
  name: varchar({ length: 120 }).notNull(),
  startTime: varchar({ length: 5 }).notNull(), // "09:00" Africa/Cairo
  endTime: varchar({ length: 5 }).notNull(), // "17:00" (may be < start for overnight)
  daysOfWeek: jsonOf<number[]>().notNull(), // 0=Sunday … 6=Saturday
  hubId: ref().references(() => hubs.id),
  zoneId: ref().references(() => zones.id),
  requiredCouriers: int().notNull().default(1),
  hourlyRateCents: int(), // overrides the hero's own hourly rate
  breakMinutes: int().notNull().default(30),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const shifts = mysqlTable(
  'shifts',
  {
    id: id(),
    courierId: ref().notNull().references(() => couriers.id, { onDelete: 'cascade' }),
    templateId: ref().references(() => shiftTemplates.id),
    hubId: ref().references(() => hubs.id),
    zoneId: ref().references(() => zones.id),
    startAt: ts().notNull(),
    endAt: ts().notNull(),
    status: mysqlEnum(ShiftStatus).notNull().default('SCHEDULED'),
    clockInAt: ts(),
    clockOutAt: ts(),
    clockInLat: double(),
    clockInLng: double(),
    clockOutLat: double(),
    clockOutLng: double(),
    workedMinutes: int().notNull().default(0),
    breakMinutes: int().notNull().default(0),
    lateMinutes: int().notNull().default(0),
    overtimeMinutes: int().notNull().default(0),
    hourlyRateCents: cents(), // frozen when booked
    payoutId: ref().references(() => courierPayouts.id),
    notes: varchar({ length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('shifts_courier_start_idx').on(t.courierId, t.startAt), index('shifts_status_start_idx').on(t.status, t.startAt)],
);

export const courierAdjustments = mysqlTable(
  'courier_adjustments',
  {
    id: id(),
    courierId: ref().notNull().references(() => couriers.id),
    type: mysqlEnum(AdjustmentType).notNull(),
    amountCents: int().notNull(), // always positive; the type gives the sign
    reason: varchar({ length: 500 }).notNull(),
    orderId: ref().references(() => orders.id),
    payoutId: ref().references(() => courierPayouts.id),
    createdById: ref(),
    createdAt: createdAt(),
  },
  (t) => [index('cadj_courier_time_idx').on(t.courierId, t.createdAt)],
);

// ---------------------------------------------------------------------------
//  Double-entry ledger
// ---------------------------------------------------------------------------

export const ledgerAccounts = mysqlTable(
  'ledger_accounts',
  {
    id: id(),
    code: varchar({ length: 80 }).notNull().unique(), // 1100, 2100:BRAND:<id> …
    name: varchar({ length: 150 }).notNull(),
    type: mysqlEnum(LedgerAccountType).notNull(),
    brandId: ref().references(() => brands.id),
    courierId: ref().references(() => couriers.id),
    balanceCents: int().notNull().default(0), // signed in the account's normal direction
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('la_brand_idx').on(t.brandId), index('la_courier_idx').on(t.courierId)],
);

export const ledgerTransactions = mysqlTable(
  'ledger_transactions',
  {
    id: id(),
    kind: mysqlEnum(LedgerTxKind).notNull(),
    reference: varchar({ length: 120 }).notNull().unique(), // idempotency key, e.g. order:<id>:cod
    description: varchar({ length: 300 }).notNull(),
    orderId: ref().references(() => orders.id),
    createdById: ref(),
    metadata: jsonOf<Record<string, unknown> | null>(),
    createdAt: createdAt(),
  },
  (t) => [index('lt_order_idx').on(t.orderId), index('lt_kind_time_idx').on(t.kind, t.createdAt)],
);

export const ledgerEntries = mysqlTable(
  'ledger_entries',
  {
    id: id(),
    transactionId: ref().notNull().references(() => ledgerTransactions.id, { onDelete: 'cascade' }),
    accountId: ref().notNull().references(() => ledgerAccounts.id),
    debitCents: cents(),
    creditCents: cents(),
    createdAt: createdAt(),
  },
  (t) => [index('le_account_idx').on(t.accountId, t.createdAt), index('le_tx_idx').on(t.transactionId)],
);

// ---------------------------------------------------------------------------
//  Integrations: webhooks, e-commerce connectors, notifications
// ---------------------------------------------------------------------------

export const webhookEndpoints = mysqlTable(
  'webhook_endpoints',
  {
    id: id(),
    brandId: ref().notNull().references(() => brands.id, { onDelete: 'cascade' }),
    url: varchar({ length: 500 }).notNull(),
    secret: varchar({ length: 100 }).notNull(), // HMAC-SHA256 signing secret
    events: jsonOf<string[]>().notNull(), // ["order.delivered"] or ["*"]
    isActive: boolean().notNull().default(true),
    description: varchar({ length: 300 }),
    failureCount: int().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wh_brand_idx').on(t.brandId)],
);

export const webhookDeliveries = mysqlTable(
  'webhook_deliveries',
  {
    id: id(),
    endpointId: ref().notNull().references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    event: varchar({ length: 60 }).notNull(),
    payload: jsonOf<unknown>().notNull(),
    status: mysqlEnum(DeliveryStatus).notNull().default('PENDING'),
    attempts: int().notNull().default(0),
    nextAttemptAt: createdAt(),
    lastResponseCode: int(),
    lastResponseBody: text(),
    lastError: varchar({ length: 1000 }),
    deliveredAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('whd_status_next_idx').on(t.status, t.nextAttemptAt), index('whd_endpoint_idx').on(t.endpointId, t.createdAt)],
);

export const integrationConnections = mysqlTable(
  'integration_connections',
  {
    id: id(),
    brandId: ref().notNull().references(() => brands.id, { onDelete: 'cascade' }),
    provider: mysqlEnum(IntegrationProvider).notNull(),
    shopDomain: varchar({ length: 191 }).notNull().default(''),
    credentials: text(), // AES-256-GCM encrypted JSON
    settings: jsonOf<Record<string, unknown> | null>(),
    inboundSecret: varchar({ length: 100 }).notNull(),
    status: mysqlEnum(IntegrationStatus).notNull().default('ACTIVE'),
    lastSyncAt: ts(),
    lastError: varchar({ length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('integ_uq').on(t.brandId, t.provider, t.shopDomain)],
);

export const notifications = mysqlTable(
  'notifications',
  {
    id: id(),
    channel: mysqlEnum(NotificationChannel).notNull(),
    recipient: varchar({ length: 191 }).notNull(), // phone / email / userId
    userId: ref().references(() => users.id, { onDelete: 'set null' }),
    orderId: ref(),
    template: varchar({ length: 60 }).notNull(),
    locale: mysqlEnum(Locale).notNull().default('ar'),
    title: varchar({ length: 200 }),
    body: text().notNull(),
    data: jsonOf<Record<string, unknown> | null>(),
    status: mysqlEnum(NotificationStatus).notNull().default('QUEUED'),
    provider: varchar({ length: 40 }),
    providerMessageId: varchar({ length: 120 }),
    error: varchar({ length: 1000 }),
    attempts: int().notNull().default(0),
    sentAt: ts(),
    readAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [
    index('notif_user_status_idx').on(t.userId, t.status),
    index('notif_status_time_idx').on(t.status, t.createdAt),
    index('notif_order_idx').on(t.orderId),
  ],
);

// ---------------------------------------------------------------------------
//  Customer support
// ---------------------------------------------------------------------------

export const tickets = mysqlTable(
  'tickets',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    subject: varchar({ length: 200 }).notNull(),
    category: mysqlEnum(TicketCategory).notNull(),
    priority: mysqlEnum(TicketPriority).notNull().default('MEDIUM'),
    status: mysqlEnum(TicketStatus).notNull().default('OPEN'),
    orderId: ref().references(() => orders.id),
    brandId: ref().references(() => brands.id),
    customerId: ref().references(() => customers.id),
    openedById: ref(),
    openedByType: mysqlEnum(ActorType).notNull(),
    contactName: varchar({ length: 150 }),
    contactPhone: varchar({ length: 20 }),
    assigneeId: ref().references(() => users.id),
    slaDueAt: ts(),
    resolvedAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('tickets_status_prio_idx').on(t.status, t.priority),
    index('tickets_brand_idx').on(t.brandId),
    index('tickets_order_idx').on(t.orderId),
  ],
);

export const ticketMessages = mysqlTable(
  'ticket_messages',
  {
    id: id(),
    ticketId: ref().notNull().references(() => tickets.id, { onDelete: 'cascade' }),
    authorId: ref(),
    authorType: mysqlEnum(ActorType).notNull(),
    authorName: varchar({ length: 150 }).notNull(),
    body: text().notNull(),
    isInternal: boolean().notNull().default(false),
    attachments: jsonOf<string[]>(),
    createdAt: createdAt(),
  },
  (t) => [index('tm_ticket_time_idx').on(t.ticketId, t.createdAt)],
);

// ---------------------------------------------------------------------------
//  Platform
// ---------------------------------------------------------------------------

/** Atomic counters for human codes (runsheets, tickets, pickups, invoices …). */
export const sequences = mysqlTable('sequences', {
  key: varchar({ length: 80 }).primaryKey(),
  value: int().notNull().default(0),
});

export const systemSettings = mysqlTable('system_settings', {
  key: varchar({ length: 80 }).primaryKey(),
  value: jsonOf<unknown>().notNull(),
  description: varchar({ length: 300 }),
  updatedById: ref(),
  updatedAt: updatedAt(),
});

export const files = mysqlTable('files', {
  id: id(),
  key: varchar({ length: 300 }).notNull().unique(),
  url: varchar({ length: 500 }).notNull(),
  mimeType: varchar({ length: 100 }).notNull(),
  sizeBytes: int().notNull(),
  purpose: varchar({ length: 40 }).notNull(), // pod_photo, signature, courier_document, handover_proof, logo
  uploadedById: ref(),
  createdAt: createdAt(),
});

/** Background job lock / heartbeat so overlapping cron ticks never double-process. */
export const jobLocks = mysqlTable('job_locks', {
  name: varchar({ length: 60 }).primaryKey(),
  lockedUntil: ts().notNull(),
  lastRunAt: ts(),
  lastResult: varchar({ length: 1000 }),
});

// ---------------------------------------------------------------------------
//  v1.1 — delivery integrity, address intelligence, money programs, intake
// ---------------------------------------------------------------------------

/** Calls from heroes to recipients (masked through a proxy number when a provider is configured). */
export const callLogs = mysqlTable(
  'call_logs',
  {
    id: id(),
    orderId: ref().notNull().references(() => orders.id, { onDelete: 'cascade' }),
    courierId: ref().notNull().references(() => couriers.id),
    provider: varchar({ length: 30 }).notNull(), // console | twilio_proxy | direct
    providerCallId: varchar({ length: 120 }),
    proxyNumber: varchar({ length: 20 }),
    status: mysqlEnum(CallStatus).notNull().default('INITIATED'),
    durationSeconds: int().notNull().default(0),
    startedAt: createdAt(),
    endedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('call_order_idx').on(t.orderId, t.createdAt), index('call_courier_idx').on(t.courierId, t.createdAt)],
);

/** Address book per customer phone — verified pins are reused across brands. */
export const customerAddresses = mysqlTable(
  'customer_addresses',
  {
    id: id(),
    customerId: ref().notNull().references(() => customers.id, { onDelete: 'cascade' }),
    label: varchar({ length: 60 }),
    addressLine: varchar({ length: 500 }).notNull(),
    building: varchar({ length: 50 }),
    floor: varchar({ length: 20 }),
    apartment: varchar({ length: 20 }),
    landmark: varchar({ length: 200 }),
    zoneId: ref().notNull().references(() => zones.id),
    lat: double(),
    lng: double(),
    isVerified: boolean().notNull().default(false), // pin confirmed by the customer or a successful delivery
    source: mysqlEnum(AddressSource).notNull().default('ORDER'),
    usageCount: int().notNull().default(0),
    deliveredCount: int().notNull().default(0),
    lastUsedAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('caddr_customer_idx').on(t.customerId, t.lastUsedAt)],
);

/** Lost / damaged / missing-item claims filed by brands, paid through the ledger. */
export const claims = mysqlTable(
  'claims',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    orderId: ref().notNull().references(() => orders.id),
    brandId: ref().notNull().references(() => brands.id),
    type: mysqlEnum(ClaimType).notNull(),
    status: mysqlEnum(ClaimStatus).notNull().default('OPEN'),
    claimedCents: int().notNull(),
    approvedCents: cents(),
    liabilityCapCents: cents(),
    description: varchar({ length: 2000 }).notNull(),
    evidence: jsonOf<string[]>(), // file URLs
    decisionNote: varchar({ length: 1000 }),
    decidedById: ref(),
    decidedAt: ts(),
    paidAt: ts(),
    courierId: ref(), // hero held responsible (optional)
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('claims_brand_status_idx').on(t.brandId, t.status), index('claims_order_idx').on(t.orderId)],
);

/** Early payouts of the wallet balance and advances against in-transit COD. */
export const brandAdvances = mysqlTable(
  'brand_advances',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(),
    brandId: ref().notNull().references(() => brands.id),
    type: mysqlEnum(AdvanceType).notNull(),
    status: mysqlEnum(AdvanceStatus).notNull().default('REQUESTED'),
    amountCents: int().notNull(),
    feeCents: cents(),
    recoveredCents: cents(),
    method: mysqlEnum(PayoutMethod),
    paymentReference: varchar({ length: 120 }),
    notes: varchar({ length: 1000 }),
    requestedById: ref(),
    approvedById: ref(),
    approvedAt: ts(),
    paidAt: ts(),
    recoveredAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('adv_brand_status_idx').on(t.brandId, t.status)],
);

export type OrderLinkItem = { name: string; quantity: number; priceCents: number };

/** Shareable order forms for social sellers: the buyer fills in their own name, phone and address. */
export const orderLinks = mysqlTable(
  'order_links',
  {
    id: id(),
    code: varchar({ length: 16 }).notNull().unique(), // public slug: /o/<code>
    brandId: ref().notNull().references(() => brands.id, { onDelete: 'cascade' }),
    title: varchar({ length: 150 }).notNull(),
    description: varchar({ length: 1000 }),
    items: jsonOf<OrderLinkItem[]>().notNull(),
    codAmountCents: cents(),
    paymentMethod: mysqlEnum(PaymentMethod).notNull().default('COD'),
    serviceLevel: mysqlEnum(ServiceLevel).notNull().default('STANDARD'),
    weightGrams: int().notNull().default(1000),
    allowOpening: boolean().notNull().default(false),
    notes: varchar({ length: 500 }),
    maxUses: int(), // null = unlimited
    usesCount: int().notNull().default(0),
    expiresAt: ts(),
    isActive: boolean().notNull().default(true),
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('olink_brand_idx').on(t.brandId)],
);

/** Web Push subscriptions (heroes, staff, brand users). */
export const pushSubscriptions = mysqlTable(
  'push_subscriptions',
  {
    id: id(),
    userId: ref().notNull().references(() => users.id, { onDelete: 'cascade' }),
    endpoint: varchar({ length: 700 }).notNull(),
    endpointHash: varchar({ length: 64 }).notNull().unique(), // sha256(endpoint) — endpoints are too long to index
    p256dh: varchar({ length: 200 }).notNull(),
    auth: varchar({ length: 100 }).notNull(),
    userAgent: varchar({ length: 300 }),
    failures: int().notNull().default(0),
    lastUsedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('push_user_idx').on(t.userId)],
);

/** Messages customers send back (WhatsApp / SMS replies) and what we understood. */
export const inboundMessages = mysqlTable(
  'inbound_messages',
  {
    id: id(),
    channel: mysqlEnum(NotificationChannel).notNull(),
    fromPhone: varchar({ length: 20 }).notNull(),
    body: text(),
    providerMessageId: varchar({ length: 120 }).unique(),
    orderId: ref().references(() => orders.id, { onDelete: 'set null' }),
    intent: mysqlEnum(InboundIntent).notNull().default('OTHER'),
    payload: jsonOf<Record<string, unknown> | null>(),
    processedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index('inbound_phone_idx').on(t.fromPhone, t.createdAt), index('inbound_order_idx').on(t.orderId)],
);

/** Partner couriers for destinations outside our own network (manual or API handoff). */
export const carrierPartners = mysqlTable('carrier_partners', {
  id: id(),
  code: varchar({ length: 20 }).notNull().unique(),
  name: varchar({ length: 120 }).notNull(),
  apiType: varchar({ length: 30 }).notNull().default('MANUAL'), // MANUAL | <provider adapter>
  credentials: text(), // AES-256-GCM encrypted JSON
  trackingUrlTemplate: varchar({ length: 300 }), // e.g. https://partner.example/track/{tn}
  governorateCodes: jsonOf<string[]>(), // coverage
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
//  v1.2 expansion — warehousing & fulfilment (wh_*), hub-to-hub line-haul and intercity (lh_*)
// ---------------------------------------------------------------------------
// v1.2 expansion: imports kept inside the block so the whole area is one append.
import { sql as whSql } from 'drizzle-orm';
import { check as whCheck } from 'drizzle-orm/mysql-core';

export const WhLocationKind = ['STORAGE', 'RECEIVING', 'PACKING', 'DAMAGED'] as const;
export type WhLocationKind = (typeof WhLocationKind)[number];
export const WhInboundStatus = ['ANNOUNCED', 'RECEIVING', 'RECEIVED', 'CANCELLED'] as const;
export type WhInboundStatus = (typeof WhInboundStatus)[number];
export const WhMovementType = ['RECEIVED', 'PUT_AWAY', 'RESERVED', 'UNRESERVED', 'PICKED', 'PACKED', 'SHIPPED', 'RETURNED', 'ADJUSTED', 'DAMAGED'] as const;
export type WhMovementType = (typeof WhMovementType)[number];
export const WhOrderStatus = ['RESERVED', 'PICKING', 'PICKED', 'HANDED_OFF', 'RETURNED', 'CANCELLED'] as const;
export type WhOrderStatus = (typeof WhOrderStatus)[number];
export const WhChargeType = ['INBOUND', 'PICK_PACK', 'STORAGE'] as const;
export type WhChargeType = (typeof WhChargeType)[number];
export const LhManifestStatus = ['OPEN', 'IN_TRANSIT', 'RECEIVING', 'COMPLETED', 'CANCELLED'] as const;
export type LhManifestStatus = (typeof LhManifestStatus)[number];
export const LhBagStatus = ['OPEN', 'SEALED', 'IN_TRANSIT', 'RECEIVED', 'MISSING'] as const;
export type LhBagStatus = (typeof LhBagStatus)[number];
export const LhItemStatus = ['BAGGED', 'IN_TRANSIT', 'RECEIVED', 'DAMAGED', 'MISSING', 'EXTRA'] as const;
export type LhItemStatus = (typeof LhItemStatus)[number];

/** A fulfilment warehouse lives inside an existing hub (one per hub). */
export const whWarehouses = mysqlTable('wh_warehouses', {
  id: id(),
  code: varchar({ length: 20 }).notNull().unique(), // WH-NSR
  name: varchar({ length: 120 }).notNull(),
  nameAr: varchar({ length: 120 }),
  hubId: ref().notNull().unique().references(() => hubs.id),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Storage bins (zone / aisle / bin) plus the system locations: receiving dock, packing bench, damaged quarantine. */
export const whLocations = mysqlTable(
  'wh_locations',
  {
    id: id(),
    warehouseId: ref().notNull().references(() => whWarehouses.id, { onDelete: 'cascade' }),
    code: varchar({ length: 30 }).notNull(), // A-01-03
    kind: mysqlEnum(WhLocationKind).notNull().default('STORAGE'),
    zone: varchar({ length: 10 }),
    aisle: varchar({ length: 10 }),
    bin: varchar({ length: 10 }),
    pickSeq: int().notNull().default(0), // walking order of the pick path
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('wh_loc_code_uq').on(t.warehouseId, t.code)],
);

/** Brand products / SKUs stored by GoTurtle. */
export const whProducts = mysqlTable(
  'wh_products',
  {
    id: id(),
    brandId: ref().notNull().references(() => brands.id),
    sku: varchar({ length: 60 }).notNull(),
    name: varchar({ length: 200 }).notNull(),
    barcode: varchar({ length: 60 }),
    weightGrams: int().notNull().default(500),
    dimensionsCm: jsonOf<{ l: number; w: number; h: number } | null>(),
    photoUrl: varchar({ length: 500 }),
    unitValueCents: cents(), // selling price, used as the default COD / declared value
    lowStockThreshold: int().notNull().default(0), // alert when available <= threshold (0 = off)
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('wh_product_sku_uq').on(t.brandId, t.sku), index('wh_product_barcode_idx').on(t.barcode)],
);

/** Inbound shipments: the brand announces stock, the warehouse counts it in. */
export const whInbounds = mysqlTable(
  'wh_inbounds',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(), // INB-000042
    brandId: ref().notNull().references(() => brands.id),
    warehouseId: ref().notNull().references(() => whWarehouses.id),
    status: mysqlEnum(WhInboundStatus).notNull().default('ANNOUNCED'),
    expectedDate: date({ mode: 'string' }),
    reference: varchar({ length: 100 }), // the brand's own delivery note / waybill
    notes: varchar({ length: 1000 }),
    expectedUnits: int().notNull().default(0),
    receivedUnits: int().notNull().default(0), // sellable units counted in
    damagedUnits: int().notNull().default(0),
    receivedAt: ts(),
    receivedById: ref(),
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('wh_inb_brand_status_idx').on(t.brandId, t.status), index('wh_inb_wh_status_idx').on(t.warehouseId, t.status)],
);

export const whInboundItems = mysqlTable(
  'wh_inbound_items',
  {
    id: id(),
    inboundId: ref().notNull().references(() => whInbounds.id, { onDelete: 'cascade' }),
    productId: ref().notNull().references(() => whProducts.id),
    expectedQty: int().notNull(),
    receivedQty: int().notNull().default(0),
    damagedQty: int().notNull().default(0),
  },
  (t) => [uniqueIndex('wh_inb_item_uq').on(t.inboundId, t.productId)],
);

/**
 * Units of one product in one location. A cache of the movement ledger
 * (onHand = Σ onHandDelta, reserved = Σ reservedDelta) that is locked FOR UPDATE on every change.
 */
export const whStockBalances = mysqlTable(
  'wh_stock_balances',
  {
    id: id(),
    productId: ref().notNull().references(() => whProducts.id),
    locationId: ref().notNull().references(() => whLocations.id),
    warehouseId: ref().notNull().references(() => whWarehouses.id),
    brandId: ref().notNull().references(() => brands.id),
    onHand: int().notNull().default(0),
    reserved: int().notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('wh_bal_product_loc_uq').on(t.productId, t.locationId),
    index('wh_bal_wh_idx').on(t.warehouseId),
    index('wh_bal_brand_idx').on(t.brandId),
    whCheck('wh_bal_non_negative', whSql`${t.onHand} >= 0 and ${t.reserved} >= 0 and ${t.reserved} <= ${t.onHand}`),
  ],
);

/** The stock ledger: every unit that enters, moves inside or leaves a warehouse. Append-only. */
export const whStockMovements = mysqlTable(
  'wh_stock_movements',
  {
    id: id(),
    productId: ref().notNull().references(() => whProducts.id),
    brandId: ref().notNull().references(() => brands.id),
    warehouseId: ref().notNull().references(() => whWarehouses.id),
    locationId: ref().notNull().references(() => whLocations.id),
    type: mysqlEnum(WhMovementType).notNull(),
    qty: int().notNull(), // units involved (always positive)
    onHandDelta: int().notNull().default(0),
    reservedDelta: int().notNull().default(0),
    refType: varchar({ length: 20 }), // INBOUND | ORDER | COUNT | MANUAL
    refId: varchar({ length: 32 }),
    reason: varchar({ length: 60 }),
    note: varchar({ length: 500 }),
    actorId: ref(),
    actorName: varchar({ length: 150 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('wh_mov_product_time_idx').on(t.productId, t.createdAt),
    index('wh_mov_brand_time_idx').on(t.brandId, t.createdAt),
    index('wh_mov_ref_idx').on(t.refType, t.refId),
  ],
);

/** What the brand wants delivered from stock; kept as JSON until the parcel is packed and the delivery order exists. */
export type WhDeliveryRequest = {
  recipient: { name: string; phone: string; altPhone?: string | null };
  address: { line: string; building?: string | null; floor?: string | null; apartment?: string | null; landmark?: string | null; zoneId?: string | null; lat?: number | null; lng?: number | null };
  paymentMethod: 'COD' | 'PREPAID';
  codAmountCents: number;
  serviceLevel?: 'STANDARD' | 'SAME_DAY' | 'EXPRESS' | 'SCHEDULED';
  scheduledDate?: string | null;
  feesPaidBy?: 'BRAND' | 'RECIPIENT';
  allowOpening?: boolean;
  isFragile?: boolean;
  notes?: string | null;
};

/** Fulfilment orders: reserve → pick → pack → handed to the normal delivery flow (orders.id). */
export const whOrders = mysqlTable(
  'wh_orders',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(), // FO-000042
    brandId: ref().notNull().references(() => brands.id),
    warehouseId: ref().notNull().references(() => whWarehouses.id),
    status: mysqlEnum(WhOrderStatus).notNull().default('RESERVED'),
    brandReference: varchar({ length: 100 }),
    recipientName: varchar({ length: 150 }).notNull(),
    recipientPhone: varchar({ length: 20 }).notNull(),
    delivery: jsonOf<WhDeliveryRequest>().notNull(),
    unitsCount: int().notNull().default(0),
    weightGrams: int().notNull().default(0),
    orderId: ref().references(() => orders.id), // the delivery order created at hand-off
    trackingNumber: varchar({ length: 16 }),
    notes: varchar({ length: 1000 }),
    pickedAt: ts(),
    handedOffAt: ts(),
    returnedAt: ts(),
    cancelledAt: ts(),
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('wh_order_brand_ref_uq').on(t.brandId, t.brandReference),
    index('wh_order_brand_status_idx').on(t.brandId, t.status),
    index('wh_order_wh_status_idx').on(t.warehouseId, t.status),
    index('wh_order_order_idx').on(t.orderId),
  ],
);

export const whOrderItems = mysqlTable(
  'wh_order_items',
  {
    id: id(),
    fulfillmentId: ref().notNull().references(() => whOrders.id, { onDelete: 'cascade' }),
    productId: ref().notNull().references(() => whProducts.id),
    qty: int().notNull(),
    pickedQty: int().notNull().default(0),
    restockedQty: int().notNull().default(0), // came back and returned to sellable stock
    damagedQty: int().notNull().default(0), // came back damaged
  },
  (t) => [uniqueIndex('wh_order_item_uq').on(t.fulfillmentId, t.productId)],
);

/** Which bin each reserved unit will be picked from (the pick list). */
export const whAllocations = mysqlTable(
  'wh_allocations',
  {
    id: id(),
    fulfillmentId: ref().notNull().references(() => whOrders.id, { onDelete: 'cascade' }),
    itemId: ref().notNull().references(() => whOrderItems.id, { onDelete: 'cascade' }),
    productId: ref().notNull().references(() => whProducts.id),
    locationId: ref().notNull().references(() => whLocations.id),
    qty: int().notNull(),
    pickedQty: int().notNull().default(0),
  },
  (t) => [index('wh_alloc_order_idx').on(t.fulfillmentId), index('wh_alloc_loc_idx').on(t.locationId)],
);

/** Fulfilment fees charged to the brand wallet (one row per ledger posting, same idempotent reference). */
export const whCharges = mysqlTable(
  'wh_charges',
  {
    id: id(),
    brandId: ref().notNull().references(() => brands.id),
    type: mysqlEnum(WhChargeType).notNull(),
    reference: varchar({ length: 120 }).notNull().unique(), // = ledger_transactions.reference
    day: date({ mode: 'string' }).notNull(), // Cairo business day
    units: int().notNull().default(0),
    feeCents: cents(),
    vatCents: cents(),
    totalCents: cents(),
    refId: varchar({ length: 32 }), // inbound / fulfilment order
    description: varchar({ length: 300 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('wh_charge_brand_time_idx').on(t.brandId, t.createdAt), index('wh_charge_type_day_idx').on(t.type, t.day)],
);

/** A metro area ("city" in the Ops filters): Greater Cairo, Alexandria … groups the cities that are served without a line-haul. */
export const lhMetros = mysqlTable('lh_metros', {
  id: id(),
  code: varchar({ length: 20 }).notNull().unique(), // CAI, ALX
  nameEn: varchar({ length: 100 }).notNull(),
  nameAr: varchar({ length: 100 }).notNull(),
  gatewayHubId: ref().references(() => hubs.id), // where line-haul trucks load and unload
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const lhMetroCities = mysqlTable(
  'lh_metro_cities',
  {
    cityId: varchar({ length: 32 }).primaryKey().references(() => cities.id, { onDelete: 'cascade' }),
    metroId: ref().notNull().references(() => lhMetros.id, { onDelete: 'cascade' }),
  },
  (t) => [index('lh_metro_city_idx').on(t.metroId)],
);

/** Intercity lane: which rate-card tier prices it and what we promise door to door. */
export const lhLanes = mysqlTable(
  'lh_lanes',
  {
    id: id(),
    originMetroId: ref().notNull().references(() => lhMetros.id, { onDelete: 'cascade' }),
    destMetroId: ref().notNull().references(() => lhMetros.id, { onDelete: 'cascade' }),
    tier: mysqlEnum(PricingTier).notNull().default('D'),
    promiseHours: int().notNull().default(48),
    cutoffHour: int().notNull().default(16), // Cairo hour; later orders ride the next day's truck
    isActive: boolean().notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('lh_lane_uq').on(t.originMetroId, t.destMetroId)],
);

/** A truck run between two hubs carrying sealed bags. */
export const lhManifests = mysqlTable(
  'lh_manifests',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(), // TM-000042
    originHubId: ref().notNull().references(() => hubs.id),
    destHubId: ref().notNull().references(() => hubs.id),
    status: mysqlEnum(LhManifestStatus).notNull().default('OPEN'),
    vehicleType: varchar({ length: 20 }),
    vehiclePlate: varchar({ length: 20 }),
    driverName: varchar({ length: 120 }),
    driverPhone: varchar({ length: 20 }),
    notes: varchar({ length: 1000 }),
    bagsCount: int().notNull().default(0),
    ordersCount: int().notNull().default(0),
    receivedCount: int().notNull().default(0),
    missingCount: int().notNull().default(0),
    extraCount: int().notNull().default(0),
    damagedCount: int().notNull().default(0),
    dispatchedAt: ts(),
    arrivedAt: ts(),
    completedAt: ts(),
    dispatchedById: ref(),
    receivedById: ref(),
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('lh_man_origin_status_idx').on(t.originHubId, t.status), index('lh_man_dest_status_idx').on(t.destHubId, t.status)],
);

export const lhBags = mysqlTable(
  'lh_bags',
  {
    id: id(),
    code: varchar({ length: 24 }).notNull().unique(), // BG-000042
    originHubId: ref().notNull().references(() => hubs.id),
    destHubId: ref().notNull().references(() => hubs.id),
    manifestId: ref().references(() => lhManifests.id, { onDelete: 'set null' }),
    status: mysqlEnum(LhBagStatus).notNull().default('OPEN'),
    sealNumber: varchar({ length: 40 }),
    ordersCount: int().notNull().default(0),
    sealedAt: ts(),
    receivedAt: ts(),
    createdById: ref(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('lh_bag_manifest_idx').on(t.manifestId), index('lh_bag_origin_status_idx').on(t.originHubId, t.status)],
);

/** One order riding in a bag (bagId null = scanned at the destination without being on the manifest). */
export const lhItems = mysqlTable(
  'lh_items',
  {
    id: id(),
    bagId: ref().references(() => lhBags.id, { onDelete: 'cascade' }),
    manifestId: ref().references(() => lhManifests.id, { onDelete: 'set null' }),
    orderId: ref().notNull().references(() => orders.id, { onDelete: 'cascade' }),
    status: mysqlEnum(LhItemStatus).notNull().default('BAGGED'),
    note: varchar({ length: 500 }),
    scannedById: ref(),
    receivedById: ref(),
    receivedAt: ts(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('lh_item_order_idx').on(t.orderId, t.status), index('lh_item_bag_idx').on(t.bagId), index('lh_item_manifest_idx').on(t.manifestId, t.status)],
);
