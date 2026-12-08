import { HttpStatus } from '@nestjs/common';
import { normalizeEgyptPhone } from '@goturtle/shared';
import { DomainError } from '../../common/errors';

/**
 * Typed registry of the system settings stored in `system_settings`.
 * Each key holds one JSON object. Values are validated field by field and
 * merged over the defaults, so readers always get a complete object even
 * before an admin saved anything.
 */
export interface CompanySettings {
  name: string;
  legalName: string;
  taxId: string;
  address: string;
  supportPhone: string;
  supportWhatsapp: string;
  email: string;
  logoUrl: string;
}

export interface NotificationSettings {
  /** SMS/WhatsApp the recipient when a brand books the shipment. */
  customerSmsOnCreated: boolean;
  onOutForDelivery: boolean;
  onDelivered: boolean;
  onFailed: boolean;
  onReturned: boolean;
  /** Channel used for customer order updates (OTP codes always go by SMS). */
  channel: 'SMS' | 'WHATSAPP';
}

export interface OperationsSettings {
  maxAttempts: number;
  autoReturnOnRefusal: boolean;
  /** COD above this amount requires a delivery OTP (0 = never). */
  deliveryOtpForCodAboveCents: number;
  defaultCashLimitCents: number;
  /** Cairo hour after which pickup requests roll to the next day. */
  pickupCutoffHour: number;
}

// v1.2 customer
/** Customer experience: message delivery, delivery preferences, self-service returns and the WhatsApp bot. */
export interface CustomerSettings {
  /** Re-send a WhatsApp message by SMS when it fails or is not delivered in time. */
  smsFallbackEnabled: boolean;
  /** Minutes to wait for a WhatsApp delivery receipt before the SMS fallback (0 = only when WhatsApp fails). */
  whatsappFallbackMinutes: number;
  /** Send attempts per message before it is marked failed (backoff 1, 5, 15, 30 … minutes). */
  messageMaxAttempts: number;
  /** Customers can set delivery preferences on the tracking page and on WhatsApp. */
  preferencesEnabled: boolean;
  /** Offer a customer's last preferences again on their next order. */
  rememberPreferences: boolean;
  /** Customers can request returns / exchanges (each brand can still switch it off). */
  returnsEnabled: boolean;
  /** Defaults for brands that have not set their own return policy. */
  returnWindowDays: number;
  returnFeePayer: 'BRAND' | 'CUSTOMER';
  returnAutoApprove: boolean;
  exchangeAllowed: boolean;
  /** Answer inbound WhatsApp messages with the self-service menu. */
  botEnabled: boolean;
  /** Messages one phone can send per minute before the bot stops answering. */
  botRateLimitPerMinute: number;
  /** Minutes of silence after which a conversation starts again from the menu. */
  botSessionMinutes: number;
}

export interface BrandingSettings {
  primaryColor: string;
}

/** Delivery integrity: RTO shield (confirmations, holds, prepayment) and failed-attempt proof. */
export interface IntegritySettings {
  /** Ask risky / high-COD recipients to confirm before dispatch. */
  confirmationEnabled: boolean;
  /** Ask for confirmation at or above this COD risk score. */
  confirmAboveRisk: number;
  /** …or when the COD amount is at least this (piasters). */
  confirmCodAboveCents: number;
  /** Unconfirmed orders at or above this risk are held and cannot be dispatched. */
  holdUnconfirmedAboveRisk: number;
  /** Hours without a reply before a confirmation counts as NO_RESPONSE. */
  noResponseAfterHours: number;
  /** COD orders at or above this risk are held until the brand collects online (100 = only the maximum score). */
  prepayAboveRisk: number;
  /** A hero must be this close to the pin to report a failed attempt (0 = off). */
  failedAttemptGeofenceMeters: number;
  /** Logged calls required before "customer unreachable / not present" (0 = off). */
  unreachableMinCalls: number;
  /** Minimum minutes between two counted calls. */
  unreachableMinSpacingMinutes: number;
  /** Hours the customer has to dispute a failed attempt. */
  attemptDisputeWindowHours: number;
  /** Ask recipients without a map pin to share their location before delivery. */
  requestPinWhenMissing: boolean;
  /** Channel for confirmation, attempt verification and location requests. */
  confirmationChannel: 'WHATSAPP' | 'SMS';
}

export interface FinanceSettings {
  /** Company InstaPay address shown to recipients paying at the door. */
  instapayAddress: string;
  /** Company mobile wallet (Vodafone Cash, Orange Cash …) for door payments. */
  walletNumber: string;
  acceptedCollectionMethods: Array<'CASH' | 'INSTAPAY' | 'WALLET' | 'CARD' | 'PAYMENT_LINK'>;
  /** Fee on early payouts of the wallet balance, basis points (100 = 1 %). */
  earlyPayoutFeeBp: number;
  /** Fee on advances against in-transit COD, basis points. */
  codAdvanceFeeBp: number;
  /** Max share of in-transit COD that can be advanced, basis points (5000 = 50 %). */
  codAdvanceMaxRateBp: number;
  advanceMinCents: number;
  /** Liability cap for claims when the order has no declared value. */
  claimDefaultCapCents: number;
  /** Damaged / missing / wrong item claims must be filed within this many hours of delivery or return. */
  claimWindowHours: number;
  weightToleranceGrams: number;
  weightTolerancePct: number;
  /** Volumetric weight (kg) = L × W × H (cm) / divisor. */
  volumetricDivisor: number;
  weightDisputeWindowHours: number;
}

/** A demand multiplier for a date range (Ramadan, White Friday, Eid …), Cairo days inclusive. */
export interface ForecastEvent {
  name: string;
  from: string;
  to: string;
  multiplier: number;
}

export interface PlatformSettings {
  /** Parcels one hero delivers in a shift — staffing = ceil(forecast / this). */
  ordersPerHeroPerShift: number;
  forecastEvents: ForecastEvent[];
  /** Default per-parcel fee owed to a partner carrier (piasters) when the partner has none. */
  partnerFeeCents: number;
  /** Travel-time source for route optimisation (osrm / google need OSRM_URL / GOOGLE_MAPS_API_KEY). */
  routingProvider: 'haversine' | 'osrm' | 'google';
}

// v1.2 security
export interface SecuritySettings {
  /** Staff must set up two-step login before they can sign in. */
  twoFactorRequiredForStaff: boolean;
  /** Failed sign-ins on one account before it is locked (0 = never lock). */
  lockoutThreshold: number;
  /** Failures are counted inside this many minutes. */
  lockoutWindowMinutes: number;
  /** First lock length; every repeated lock doubles it (capped at 24 hours). */
  lockoutMinutes: number;
  /** Failed sign-ins from one IP address before the address is locked (0 = off). */
  ipLockoutThreshold: number;
  /** Tell users (in-app + e-mail) when their account signs in on a device it has not used before. */
  newDeviceAlerts: boolean;
  /** API keys older than this many days are listed as due for rotation. */
  apiKeyRotationDays: number;
  /** Hours the old key keeps working after a rotation. */
  apiKeyOverlapHours: number;
  backupEnabled: boolean;
  /** Cairo hour (0–23) after which the daily backup starts. */
  backupHour: number;
  backupRetentionDays: number;
  /** Alert admins when one error repeats this many times inside the window (0 = only alert on new errors). */
  errorAlertThreshold: number;
  errorAlertWindowMinutes: number;
  /** Count periods with no health sample (app stopped) as downtime on the status page. */
  statusGapsAsDowntime: boolean;
}

// v1.2 growth
/** Self-signup, public price calculator, hero recruitment & training, referrals. */
export interface GrowthSettings {
  /** Public /signup accepts new brand applications. */
  signupEnabled: boolean;
  /** Public /join accepts new hero applications. */
  recruitmentEnabled: boolean;
  /** Public /pricing calculator is available. */
  calculatorEnabled: boolean;
  /** Pricing plan the public calculator quotes from ('' = the default plan). */
  calculatorPlanId: string;
  /** Largest KYC / onboarding document an applicant may upload (MB). */
  maxDocumentMb: number;
  /** A hero applicant must pass the training quiz before activation. */
  trainingRequired: boolean;
  trainingPassMarkPct: number;
  trainingQuestionsPerAttempt: number;
  referralsEnabled: boolean;
  /** Bonus for inviting a hero, paid once that hero completes `heroReferralDeliveries` deliveries. */
  heroReferralBonusCents: number;
  heroReferralDeliveries: number;
  /** Bonus for inviting a brand, paid once that brand has `brandReferralOrders` delivered orders. */
  brandReferralBonusCents: number;
  brandReferralOrders: number;
}

/** v1.2 money: hero cash-outs & advances, peak surcharges, time slots, ETA e-invoicing, gateway mode. */
export interface Money2Settings {
  cashoutEnabled: boolean;
  /** INSTANT = approved and sent to the payout provider at once; BATCH = waits for Ops and the daily export. */
  cashoutMode: 'INSTANT' | 'BATCH';
  /** Payout provider adapter (manual = Ops pays from the bank / wallet portal; console = sandbox that pays instantly). */
  cashoutProvider: 'manual' | 'console';
  cashoutMinCents: number;
  cashoutFeeFlatCents: number;
  cashoutFeeBp: number;
  /** Most a hero can request per Cairo day (0 = no limit). */
  cashoutDailyLimitCents: number;
  /** Earnings become available this many hours after they are posted. */
  cashoutHoldHours: number;
  advanceEnabled: boolean;
  /** Advance limit = this % of the earnings of the last `advanceLookbackDays` days … */
  advanceMultiplierPct: number;
  /** … capped at this amount. */
  advanceMaxCents: number;
  advanceMinCents: number;
  advanceLookbackDays: number;
  /** A hero is eligible after this many days since joining … */
  advanceMinTenureDays: number;
  /** … and this many delivered parcels. */
  advanceMinDeliveries: number;
  /** Share of every future delivery earning deducted until the advance is repaid. */
  advanceRepaymentPct: number;
  surchargesEnabled: boolean;
  surchargeStacking: 'STACK' | 'HIGHEST' | 'FIRST';
  /** Cap on the total surcharge of one order (0 = none). */
  surchargeCapCents: number;
  /** Cap as basis points of the base shipping fee (0 = none). */
  surchargeCapBp: number;
  /** Default share of the surcharge paid to the delivering hero as a bonus (bp). */
  surchargeHeroShareBp: number;
  slotsEnabled: boolean;
  /** How many days ahead a slot can be booked. */
  slotDaysAhead: number;
  /** A slot can be booked or changed until this many minutes before it starts. */
  slotCutoffMinutes: number;
  /** How many times the recipient may change the slot from the tracking page. */
  slotCustomerMaxChanges: number;
  /** Let recipients choose slots that carry a price (the fee follows the order's fee payer). */
  slotCustomerPaidSlots: boolean;
  /** Minutes before / after the window still counted as on time. */
  slotGraceMinutes: number;
  etaEnabled: boolean;
  /** Create the e-invoice automatically when a settlement is paid. */
  etaAutoIssue: boolean;
  etaIssuerTaxId: string;
  etaIssuerName: string;
  etaActivityCode: string;
  etaBranchId: string;
  etaBranchGovernate: string;
  etaBranchCity: string;
  etaBranchStreet: string;
  etaBranchBuilding: string;
  etaDocumentVersion: '1.0' | '0.9';
  /** Item codes per fee line: { key, codeType: EGS | GS1, code, description, unitType }. */
  etaItemCodes: EtaItemCode[];
  /** Paymob keys in use: test keys never move real money. */
  paymobMode: 'test' | 'live';
  paymobReconEnabled: boolean;
}

export interface EtaItemCode {
  key: string;
  codeType: 'EGS' | 'GS1';
  code: string;
  description: string;
  unitType: string;
}

// v1.2 expansion
/** Fulfilment fees (before VAT, charged to the brand wallet) and the intercity transfer rule. */
export interface ExpansionSettings {
  /** Storage fee per unit per day (piasters). */
  storagePerUnitDayCents: number;
  /** Pick & pack fee per fulfilment order (piasters). */
  pickPackPerOrderCents: number;
  /** Pick & pack fee per unit in the order (piasters). */
  pickPackPerItemCents: number;
  /** Inbound handling fee per unit counted in (piasters). */
  inboundPerUnitCents: number;
  /** Orders whose pickup and delivery are in different cities must ride a transfer manifest before last-mile dispatch. */
  enforceIntercityTransfer: boolean;
  /** Push a notification to brand owners when a product drops to its low-stock threshold. */
  lowStockPush: boolean;
}

// hero safety
/** SOS & incident reports: numbers shown to heroes and who gets the SOS text message. */
export interface SafetySettings {
  /** GoTurtle Ops emergency line on the hero SOS screen ('' = the hero's hub phone, then the company support phone). */
  opsEmergencyPhone: string;
  policeNumber: string;
  ambulanceNumber: string;
  /** Mobile number that receives an SMS / WhatsApp for every SOS ('' = push + in-app only). */
  sosAlertPhone: string;
  sosAlertChannel: 'SMS' | 'WHATSAPP';
  /** How often the hero app sends its position while an SOS is open (seconds). */
  sosLocationIntervalSeconds: number;
  /** Open a support ticket for every non-SOS report. */
  ticketForReports: boolean;
}

export interface SettingsMap {
  customer: CustomerSettings; // v1.2 customer
  company: CompanySettings;
  notifications: NotificationSettings;
  operations: OperationsSettings;
  branding: BrandingSettings;
  integrity: IntegritySettings;
  finance: FinanceSettings;
  platform: PlatformSettings;
  security: SecuritySettings; // v1.2 security
  growth: GrowthSettings; // v1.2 growth
  money2: Money2Settings; // v1.2 money
  expansion: ExpansionSettings; // v1.2 expansion
  safety: SafetySettings; // hero safety
}
export type SettingKey = keyof SettingsMap;

type FieldSpec =
  | { type: 'string'; max: number; pattern?: RegExp; format?: 'email' | 'url' | 'mobile' | 'phone' }
  | { type: 'boolean' }
  | { type: 'int'; min: number; max: number }
  | { type: 'enum'; values: readonly string[] }
  /** A set of enum values (stored de-duplicated, in the order of `values`). */
  | { type: 'enumList'; values: readonly string[]; minItems?: number }
  /** JSON array; `item` returns an error message for an invalid element (null = valid). */
  | { type: 'list'; max: number; item: (value: unknown) => string | null };

interface SettingDefinition<T> {
  description: string;
  defaults: T;
  fields: { [K in keyof T]: FieldSpec };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^(https?:\/\/|\/)[^\s]*$/;
const PHONE = /^\+?[0-9][0-9 -]{2,19}$/;

export const SETTINGS: { [K in SettingKey]: SettingDefinition<SettingsMap[K]> } = {
  // v1.2 customer
  customer: {
    description: 'Customer experience: WhatsApp/SMS delivery and fallback, delivery preferences, self-service returns and the WhatsApp bot',
    defaults: {
      smsFallbackEnabled: true,
      whatsappFallbackMinutes: 15,
      messageMaxAttempts: 4,
      preferencesEnabled: true,
      rememberPreferences: true,
      returnsEnabled: true,
      returnWindowDays: 14,
      returnFeePayer: 'CUSTOMER',
      returnAutoApprove: false,
      exchangeAllowed: true,
      botEnabled: true,
      botRateLimitPerMinute: 12,
      botSessionMinutes: 30,
    },
    fields: {
      smsFallbackEnabled: { type: 'boolean' },
      whatsappFallbackMinutes: { type: 'int', min: 0, max: 1440 },
      messageMaxAttempts: { type: 'int', min: 1, max: 8 },
      preferencesEnabled: { type: 'boolean' },
      rememberPreferences: { type: 'boolean' },
      returnsEnabled: { type: 'boolean' },
      returnWindowDays: { type: 'int', min: 1, max: 90 },
      returnFeePayer: { type: 'enum', values: ['BRAND', 'CUSTOMER'] },
      returnAutoApprove: { type: 'boolean' },
      exchangeAllowed: { type: 'boolean' },
      botEnabled: { type: 'boolean' },
      botRateLimitPerMinute: { type: 'int', min: 1, max: 120 },
      botSessionMinutes: { type: 'int', min: 5, max: 1440 },
    },
  },
  company: {
    description: 'Company profile shown on labels, invoices, emails and the tracking page',
    defaults: {
      name: 'GoTurtle',
      legalName: 'GoTurtle Logistics S.A.E.',
      taxId: '',
      address: 'Cairo, Egypt',
      supportPhone: '',
      supportWhatsapp: '',
      email: '',
      logoUrl: '',
    },
    fields: {
      name: { type: 'string', max: 120 },
      legalName: { type: 'string', max: 200 },
      taxId: { type: 'string', max: 50 },
      address: { type: 'string', max: 300 },
      supportPhone: { type: 'string', max: 20, format: 'phone' },
      supportWhatsapp: { type: 'string', max: 20, format: 'mobile' },
      email: { type: 'string', max: 191, format: 'email' },
      logoUrl: { type: 'string', max: 500, format: 'url' },
    },
  },
  notifications: {
    description: 'Which order updates are sent to recipients, and on which channel',
    defaults: {
      customerSmsOnCreated: false,
      onOutForDelivery: true,
      onDelivered: true,
      onFailed: true,
      onReturned: false,
      channel: 'SMS',
    },
    fields: {
      customerSmsOnCreated: { type: 'boolean' },
      onOutForDelivery: { type: 'boolean' },
      onDelivered: { type: 'boolean' },
      onFailed: { type: 'boolean' },
      onReturned: { type: 'boolean' },
      channel: { type: 'enum', values: ['SMS', 'WHATSAPP'] },
    },
  },
  operations: {
    description: 'Delivery rules used by operations (attempts, OTP threshold, cash limits, cut-offs)',
    defaults: {
      maxAttempts: 3,
      autoReturnOnRefusal: true,
      deliveryOtpForCodAboveCents: 500_000,
      defaultCashLimitCents: 500_000,
      pickupCutoffHour: 15,
    },
    fields: {
      maxAttempts: { type: 'int', min: 1, max: 10 },
      autoReturnOnRefusal: { type: 'boolean' },
      deliveryOtpForCodAboveCents: { type: 'int', min: 0, max: 100_000_000 },
      defaultCashLimitCents: { type: 'int', min: 0, max: 100_000_000 },
      pickupCutoffHour: { type: 'int', min: 0, max: 23 },
    },
  },
  branding: {
    description: 'Portal and tracking page branding',
    defaults: { primaryColor: '#00804C' },
    fields: { primaryColor: { type: 'string', max: 7, pattern: /^#[0-9A-Fa-f]{6}$/ } },
  },
  integrity: {
    description: 'Delivery integrity: customer confirmation before dispatch, holds, prepayment and failed-attempt proof',
    defaults: {
      confirmationEnabled: true,
      confirmAboveRisk: 30,
      confirmCodAboveCents: 150_000,
      holdUnconfirmedAboveRisk: 60,
      noResponseAfterHours: 20,
      prepayAboveRisk: 85,
      failedAttemptGeofenceMeters: 300,
      unreachableMinCalls: 2,
      unreachableMinSpacingMinutes: 3,
      attemptDisputeWindowHours: 24,
      requestPinWhenMissing: true,
      confirmationChannel: 'WHATSAPP',
    },
    fields: {
      confirmationEnabled: { type: 'boolean' },
      confirmAboveRisk: { type: 'int', min: 0, max: 100 },
      confirmCodAboveCents: { type: 'int', min: 0, max: 100_000_000 },
      holdUnconfirmedAboveRisk: { type: 'int', min: 0, max: 100 },
      noResponseAfterHours: { type: 'int', min: 1, max: 168 },
      prepayAboveRisk: { type: 'int', min: 1, max: 100 },
      failedAttemptGeofenceMeters: { type: 'int', min: 0, max: 5000 },
      unreachableMinCalls: { type: 'int', min: 0, max: 5 },
      unreachableMinSpacingMinutes: { type: 'int', min: 0, max: 60 },
      attemptDisputeWindowHours: { type: 'int', min: 1, max: 168 },
      requestPinWhenMissing: { type: 'boolean' },
      confirmationChannel: { type: 'enum', values: ['WHATSAPP', 'SMS'] },
    },
  },
  finance: {
    description: 'Digital payment at the door, early payouts & COD advances, claims and hub weighing rules',
    defaults: {
      instapayAddress: '',
      walletNumber: '',
      acceptedCollectionMethods: ['CASH', 'INSTAPAY', 'WALLET', 'CARD', 'PAYMENT_LINK'],
      earlyPayoutFeeBp: 100,
      codAdvanceFeeBp: 250,
      codAdvanceMaxRateBp: 5000,
      advanceMinCents: 10_000,
      claimDefaultCapCents: 500_000,
      claimWindowHours: 72,
      weightToleranceGrams: 200,
      weightTolerancePct: 10,
      volumetricDivisor: 5000,
      weightDisputeWindowHours: 48,
    },
    fields: {
      instapayAddress: { type: 'string', max: 120, pattern: /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$|^\+?[0-9 ]{8,20}$/ },
      walletNumber: { type: 'string', max: 20, format: 'mobile' },
      acceptedCollectionMethods: { type: 'enumList', values: ['CASH', 'INSTAPAY', 'WALLET', 'CARD', 'PAYMENT_LINK'], minItems: 1 },
      earlyPayoutFeeBp: { type: 'int', min: 0, max: 2000 },
      codAdvanceFeeBp: { type: 'int', min: 0, max: 2000 },
      codAdvanceMaxRateBp: { type: 'int', min: 0, max: 9000 },
      advanceMinCents: { type: 'int', min: 100, max: 100_000_000 },
      claimDefaultCapCents: { type: 'int', min: 0, max: 100_000_000 },
      claimWindowHours: { type: 'int', min: 1, max: 2160 },
      weightToleranceGrams: { type: 'int', min: 0, max: 50_000 },
      weightTolerancePct: { type: 'int', min: 0, max: 100 },
      volumetricDivisor: { type: 'int', min: 1000, max: 10_000 },
      weightDisputeWindowHours: { type: 'int', min: 1, max: 720 },
    },
  },
  platform: {
    description: 'Demand forecast & staffing, partner carriers and route optimisation',
    defaults: { ordersPerHeroPerShift: 25, forecastEvents: [], partnerFeeCents: 4000, routingProvider: 'haversine' },
    fields: {
      ordersPerHeroPerShift: { type: 'int', min: 1, max: 500 },
      forecastEvents: { type: 'list', max: 50, item: checkForecastEvent },
      partnerFeeCents: { type: 'int', min: 0, max: 1_000_000 },
      routingProvider: { type: 'enum', values: ['haversine', 'osrm', 'google'] },
    },
  },
  // v1.2 security
  security: {
    description: 'Two-step login, sign-in lockout, API key rotation, daily backups, error alerts and the public status page',
    defaults: {
      twoFactorRequiredForStaff: false,
      lockoutThreshold: 5,
      lockoutWindowMinutes: 15,
      lockoutMinutes: 15,
      ipLockoutThreshold: 30,
      newDeviceAlerts: true,
      apiKeyRotationDays: 90,
      apiKeyOverlapHours: 24,
      backupEnabled: true,
      backupHour: 3,
      backupRetentionDays: 14,
      errorAlertThreshold: 10,
      errorAlertWindowMinutes: 10,
      statusGapsAsDowntime: true,
    },
    fields: {
      twoFactorRequiredForStaff: { type: 'boolean' },
      lockoutThreshold: { type: 'int', min: 0, max: 50 },
      lockoutWindowMinutes: { type: 'int', min: 1, max: 1440 },
      lockoutMinutes: { type: 'int', min: 1, max: 1440 },
      ipLockoutThreshold: { type: 'int', min: 0, max: 1000 },
      newDeviceAlerts: { type: 'boolean' },
      apiKeyRotationDays: { type: 'int', min: 7, max: 730 },
      apiKeyOverlapHours: { type: 'int', min: 0, max: 720 },
      backupEnabled: { type: 'boolean' },
      backupHour: { type: 'int', min: 0, max: 23 },
      backupRetentionDays: { type: 'int', min: 1, max: 365 },
      errorAlertThreshold: { type: 'int', min: 0, max: 10_000 },
      errorAlertWindowMinutes: { type: 'int', min: 1, max: 1440 },
      statusGapsAsDowntime: { type: 'boolean' },
    },
  },
  // v1.2 growth
  growth: {
    description: 'Brand self-signup, public price calculator, hero recruitment & training, referral bonuses',
    defaults: {
      signupEnabled: true,
      recruitmentEnabled: true,
      calculatorEnabled: true,
      calculatorPlanId: '',
      maxDocumentMb: 5,
      trainingRequired: true,
      trainingPassMarkPct: 80,
      trainingQuestionsPerAttempt: 5,
      referralsEnabled: true,
      heroReferralBonusCents: 20_000,
      heroReferralDeliveries: 30,
      brandReferralBonusCents: 30_000,
      brandReferralOrders: 20,
    },
    fields: {
      signupEnabled: { type: 'boolean' },
      recruitmentEnabled: { type: 'boolean' },
      calculatorEnabled: { type: 'boolean' },
      calculatorPlanId: { type: 'string', max: 32, pattern: /^[a-z0-9]+$/ },
      maxDocumentMb: { type: 'int', min: 1, max: 8 },
      trainingRequired: { type: 'boolean' },
      trainingPassMarkPct: { type: 'int', min: 1, max: 100 },
      trainingQuestionsPerAttempt: { type: 'int', min: 1, max: 50 },
      referralsEnabled: { type: 'boolean' },
      heroReferralBonusCents: { type: 'int', min: 0, max: 10_000_000 },
      heroReferralDeliveries: { type: 'int', min: 1, max: 10_000 },
      brandReferralBonusCents: { type: 'int', min: 0, max: 10_000_000 },
      brandReferralOrders: { type: 'int', min: 1, max: 100_000 },
    },
  },
  // v1.2 money
  money2: {
    description: 'Hero cash-outs and advances, peak-day surcharges, delivery time slots, ETA e-invoicing and the payment gateway mode',
    defaults: {
      cashoutEnabled: true,
      cashoutMode: 'BATCH',
      cashoutProvider: 'manual',
      cashoutMinCents: 5_000,
      cashoutFeeFlatCents: 0,
      cashoutFeeBp: 0,
      cashoutDailyLimitCents: 300_000,
      cashoutHoldHours: 24,
      advanceEnabled: true,
      advanceMultiplierPct: 50,
      advanceMaxCents: 200_000,
      advanceMinCents: 10_000,
      advanceLookbackDays: 30,
      advanceMinTenureDays: 30,
      advanceMinDeliveries: 50,
      advanceRepaymentPct: 25,
      surchargesEnabled: true,
      surchargeStacking: 'STACK',
      surchargeCapCents: 0,
      surchargeCapBp: 0,
      surchargeHeroShareBp: 0,
      slotsEnabled: true,
      slotDaysAhead: 7,
      slotCutoffMinutes: 120,
      slotCustomerMaxChanges: 2,
      slotCustomerPaidSlots: false,
      slotGraceMinutes: 15,
      etaEnabled: false,
      etaAutoIssue: false,
      etaIssuerTaxId: '',
      etaIssuerName: '',
      etaActivityCode: '',
      etaBranchId: '0',
      etaBranchGovernate: 'Cairo',
      etaBranchCity: '',
      etaBranchStreet: '',
      etaBranchBuilding: '',
      etaDocumentVersion: '1.0',
      etaItemCodes: [],
      paymobMode: 'test',
      paymobReconEnabled: true,
    },
    fields: {
      cashoutEnabled: { type: 'boolean' },
      cashoutMode: { type: 'enum', values: ['INSTANT', 'BATCH'] },
      cashoutProvider: { type: 'enum', values: ['manual', 'console'] },
      cashoutMinCents: { type: 'int', min: 100, max: 100_000_000 },
      cashoutFeeFlatCents: { type: 'int', min: 0, max: 1_000_000 },
      cashoutFeeBp: { type: 'int', min: 0, max: 2000 },
      cashoutDailyLimitCents: { type: 'int', min: 0, max: 1_000_000_000 },
      cashoutHoldHours: { type: 'int', min: 0, max: 720 },
      advanceEnabled: { type: 'boolean' },
      advanceMultiplierPct: { type: 'int', min: 0, max: 300 },
      advanceMaxCents: { type: 'int', min: 0, max: 100_000_000 },
      advanceMinCents: { type: 'int', min: 100, max: 100_000_000 },
      advanceLookbackDays: { type: 'int', min: 1, max: 180 },
      advanceMinTenureDays: { type: 'int', min: 0, max: 3650 },
      advanceMinDeliveries: { type: 'int', min: 0, max: 100_000 },
      advanceRepaymentPct: { type: 'int', min: 1, max: 100 },
      surchargesEnabled: { type: 'boolean' },
      surchargeStacking: { type: 'enum', values: ['STACK', 'HIGHEST', 'FIRST'] },
      surchargeCapCents: { type: 'int', min: 0, max: 10_000_000 },
      surchargeCapBp: { type: 'int', min: 0, max: 50_000 },
      surchargeHeroShareBp: { type: 'int', min: 0, max: 10_000 },
      slotsEnabled: { type: 'boolean' },
      slotDaysAhead: { type: 'int', min: 1, max: 30 },
      slotCutoffMinutes: { type: 'int', min: 0, max: 2880 },
      slotCustomerMaxChanges: { type: 'int', min: 0, max: 10 },
      slotCustomerPaidSlots: { type: 'boolean' },
      slotGraceMinutes: { type: 'int', min: 0, max: 180 },
      etaEnabled: { type: 'boolean' },
      etaAutoIssue: { type: 'boolean' },
      etaIssuerTaxId: { type: 'string', max: 20, pattern: /^[0-9]{9}$/ },
      etaIssuerName: { type: 'string', max: 200 },
      etaActivityCode: { type: 'string', max: 10, pattern: /^[0-9]{4}$/ },
      etaBranchId: { type: 'string', max: 10, pattern: /^[0-9]{1,10}$/ },
      etaBranchGovernate: { type: 'string', max: 100 },
      etaBranchCity: { type: 'string', max: 100 },
      etaBranchStreet: { type: 'string', max: 200 },
      etaBranchBuilding: { type: 'string', max: 50 },
      etaDocumentVersion: { type: 'enum', values: ['1.0', '0.9'] },
      etaItemCodes: { type: 'list', max: 20, item: checkEtaItemCode },
      paymobMode: { type: 'enum', values: ['test', 'live'] },
      paymobReconEnabled: { type: 'boolean' },
    },
  },
  // v1.2 expansion
  expansion: {
    description: 'Fulfilment fees (storage, pick & pack, inbound handling) and the intercity transfer rule',
    defaults: {
      storagePerUnitDayCents: 25,
      pickPackPerOrderCents: 1000,
      pickPackPerItemCents: 200,
      inboundPerUnitCents: 100,
      enforceIntercityTransfer: true,
      lowStockPush: true,
    },
    fields: {
      storagePerUnitDayCents: { type: 'int', min: 0, max: 100_000 },
      pickPackPerOrderCents: { type: 'int', min: 0, max: 1_000_000 },
      pickPackPerItemCents: { type: 'int', min: 0, max: 1_000_000 },
      inboundPerUnitCents: { type: 'int', min: 0, max: 1_000_000 },
      enforceIntercityTransfer: { type: 'boolean' },
      lowStockPush: { type: 'boolean' },
    },
  },
  // hero safety
  safety: {
    description: 'Hero safety: emergency numbers on the SOS screen, SOS text alerts to an Ops phone, live location while an SOS is open',
    defaults: {
      opsEmergencyPhone: '',
      policeNumber: '122',
      ambulanceNumber: '123',
      sosAlertPhone: '',
      sosAlertChannel: 'SMS',
      sosLocationIntervalSeconds: 15,
      ticketForReports: true,
    },
    fields: {
      opsEmergencyPhone: { type: 'string', max: 20, format: 'phone' },
      policeNumber: { type: 'string', max: 6, pattern: /^[0-9]{3,6}$/ },
      ambulanceNumber: { type: 'string', max: 6, pattern: /^[0-9]{3,6}$/ },
      sosAlertPhone: { type: 'string', max: 20, format: 'mobile' },
      sosAlertChannel: { type: 'enum', values: ['SMS', 'WHATSAPP'] },
      sosLocationIntervalSeconds: { type: 'int', min: 5, max: 120 },
      ticketForReports: { type: 'boolean' },
    },
  },
};

// v1.2 money
function checkEtaItemCode(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Each item code must be an object';
  const e = v as Record<string, unknown>;
  if (typeof e.key !== 'string' || !/^[a-z_]{2,30}$/.test(e.key)) return 'key must be a fee line key (shipping, cod, return, surcharge, slot, weight, other)';
  if (e.codeType !== 'EGS' && e.codeType !== 'GS1') return 'codeType must be EGS or GS1';
  if (typeof e.code !== 'string' || !e.code.trim() || e.code.length > 60) return 'Item code is required (max 60 characters)';
  if (typeof e.description !== 'string' || !e.description.trim() || e.description.length > 200) return 'Description is required (max 200 characters)';
  if (typeof e.unitType !== 'string' || !/^[A-Z0-9]{2,5}$/.test(e.unitType)) return 'unitType must be an ETA unit code such as EA';
  return Object.keys(e).some((k) => !['key', 'codeType', 'code', 'description', 'unitType'].includes(k)) ? 'Unknown item code field' : null;
}

function checkForecastEvent(v: unknown): string | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Each event must be an object';
  const e = v as Record<string, unknown>;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (typeof e.name !== 'string' || !e.name.trim() || e.name.length > 80) return 'Event name is required (max 80 characters)';
  if (typeof e.from !== 'string' || !day.test(e.from) || typeof e.to !== 'string' || !day.test(e.to)) return 'Event dates must be YYYY-MM-DD';
  if (e.to < e.from) return 'Event end date is before its start';
  if (typeof e.multiplier !== 'number' || !Number.isFinite(e.multiplier) || e.multiplier < 0 || e.multiplier > 10) return 'Multiplier must be between 0 and 10';
  return Object.keys(e).some((k) => !['name', 'from', 'to', 'multiplier'].includes(k)) ? 'Unknown event field' : null;
}

export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];

export const isSettingKey = (key: string): key is SettingKey => (SETTING_KEYS as string[]).includes(key);

/** Fields of each setting that are safe to expose on the public (unauthenticated) endpoint. */
export const PUBLIC_SETTINGS = {
  company: ['name', 'supportPhone', 'supportWhatsapp', 'logoUrl', 'email'],
  branding: ['primaryColor'],
} as const;

/** Defaults merged with whatever is stored (ignores unknown / invalid stored fields). */
export function withDefaults<K extends SettingKey>(key: K, stored: unknown): SettingsMap[K] {
  const def = SETTINGS[key];
  const out = { ...def.defaults } as Record<string, unknown>;
  if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [field, value] of Object.entries(stored as Record<string, unknown>)) {
      const spec = (def.fields as Record<string, FieldSpec>)[field];
      if (spec && checkField(spec, value) === null) out[field] = normalizeField(spec, value);
    }
  }
  return out as unknown as SettingsMap[K];
}

/**
 * Validates a partial update and returns the complete merged value.
 * Throws INVALID_SETTING (400) with per-field errors.
 */
export function validateSetting<K extends SettingKey>(key: K, patch: unknown, current: SettingsMap[K]): SettingsMap[K] {
  const def = SETTINGS[key];
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new DomainError('INVALID_SETTING', `Setting "${key}" must be an object`, HttpStatus.BAD_REQUEST);
  }
  const errors: Array<{ field: string; message: string }> = [];
  const out = { ...current } as Record<string, unknown>;
  for (const [field, value] of Object.entries(patch as Record<string, unknown>)) {
    const spec = (def.fields as Record<string, FieldSpec>)[field];
    if (!spec) {
      errors.push({ field, message: 'Unknown field' });
      continue;
    }
    const problem = checkField(spec, value);
    if (problem) errors.push({ field, message: problem });
    else out[field] = normalizeField(spec, value);
  }
  if (errors.length) {
    throw new DomainError('INVALID_SETTING', `Invalid value for setting "${key}"`, HttpStatus.BAD_REQUEST, { errors });
  }
  return out as unknown as SettingsMap[K];
}

function checkField(spec: FieldSpec, value: unknown): string | null {
  switch (spec.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'Must be true or false';
    case 'int':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'Must be an integer';
      return value < spec.min || value > spec.max ? `Must be between ${spec.min} and ${spec.max}` : null;
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value) ? null : `Must be one of ${spec.values.join(', ')}`;
    case 'enumList':
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || !spec.values.includes(v))) return `Must be a list of ${spec.values.join(', ')}`;
      return new Set(value).size < (spec.minItems ?? 0) ? `Choose at least ${spec.minItems}` : null;
    case 'list': {
      if (!Array.isArray(value)) return 'Must be a list';
      if (value.length > spec.max) return `At most ${spec.max} entries`;
      for (const [i, item] of value.entries()) {
        const problem = spec.item(item);
        if (problem) return `Entry ${i + 1}: ${problem}`;
      }
      return null;
    }
    case 'string': {
      if (typeof value !== 'string') return 'Must be a string';
      const v = value.trim();
      if (v.length > spec.max) return `At most ${spec.max} characters`;
      if (!v) return null; // empty clears optional text
      if (spec.pattern && !spec.pattern.test(v)) return 'Invalid format';
      if (spec.format === 'email' && !EMAIL.test(v)) return 'Must be a valid email';
      if (spec.format === 'url' && !URL_RE.test(v)) return 'Must be an http(s) URL or an absolute path';
      if (spec.format === 'phone' && !PHONE.test(v)) return 'Must be a phone number';
      if (spec.format === 'mobile' && !normalizeEgyptPhone(v)) return 'Must be a valid Egyptian mobile number';
      return null;
    }
  }
}

function normalizeField(spec: FieldSpec, value: unknown): unknown {
  if (spec.type === 'enumList') return spec.values.filter((v) => (value as string[]).includes(v));
  if (spec.type === 'list') return (value as unknown[]).map((v) => (v && typeof v === 'object' && 'name' in v ? { ...(v as object), name: String((v as { name: unknown }).name).trim() } : v));
  if (spec.type !== 'string') return value;
  const v = String(value).trim();
  if (spec.format === 'mobile' && v) return normalizeEgyptPhone(v);
  if (spec.format === 'email') return v.toLowerCase();
  return v;
}
