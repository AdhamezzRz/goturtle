import { API_BASE, ApiError, buildQuery, type RequestOptions } from '@/lib/api';

/* ------------------------------------------------------------------ shared shapes (mirror apps/api/src/modules/growth) */

export type DocType = 'COMMERCIAL_REGISTER' | 'TAX_CARD' | 'NATIONAL_ID_FRONT' | 'NATIONAL_ID_BACK' | 'DRIVING_LICENSE' | 'VEHICLE_LICENSE' | 'CRIMINAL_RECORD' | 'PERSONAL_PHOTO';
export type DocStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';
export type BrandAppStatus = 'SUBMITTED' | 'CHANGES_REQUESTED' | 'APPROVED' | 'REJECTED';
export type HeroStage = 'APPLIED' | 'DOCS_CHECKED' | 'INTERVIEW' | 'TRAINING' | 'ACTIVATED' | 'REJECTED';
export type OpenHeroStage = 'APPLIED' | 'DOCS_CHECKED' | 'INTERVIEW' | 'TRAINING';
export const HERO_PIPELINE: OpenHeroStage[] = ['APPLIED', 'DOCS_CHECKED', 'INTERVIEW', 'TRAINING'];
export type ReferralStatus = 'PENDING' | 'JOINED' | 'PAID' | 'VOID';
export type PartyType = 'BRAND' | 'COURIER';
export type ServiceLevel = 'STANDARD' | 'SAME_DAY' | 'EXPRESS' | 'SCHEDULED';

export interface GrowthConfig {
  signupEnabled: boolean;
  recruitmentEnabled: boolean;
  calculatorEnabled: boolean;
  referralsEnabled: boolean;
  trainingRequired: boolean;
  maxDocumentMb: number;
  documentMime: string[];
  businessTypes: string[];
  volumeBuckets: string[];
  vehicleTypes: string[];
  brandDocuments: DocType[];
  heroDocuments: DocType[];
  noLicenceVehicles: string[];
}

export type ZoneOption = { id: string; code: string; nameEn: string; nameAr: string; tier: string; slaHours: number; city: { code: string; nameEn: string; nameAr: string } };
export interface CalculatorOptions { enabled: boolean; zones: ZoneOption[]; serviceLevels: ServiceLevel[]; includedWeightGrams: number }
export interface Quote {
  shippingFeeCents: number; weightFeeCents: number; codFeeCents: number; vatCents: number; totalFeesCents: number; subtotalCents: number;
  collectFromRecipientCents: number; netToBrandCents: number; breakdown: Array<{ key: string; cents: number }>;
}
export interface QuoteResult {
  pickupZone: { id: string; nameEn: string; nameAr: string } | null;
  deliveryZone: { id: string; nameEn: string; nameAr: string; slaHours: number };
  input: { weightGrams: number; codAmountCents: number; serviceLevel: ServiceLevel };
  includedWeightGrams: number;
  vatBp: number;
  quote: Quote;
}
export interface Estimate { pickupZoneId: string | null; deliveryZoneId: string; weightGrams: number; codAmountCents: number; serviceLevel: ServiceLevel; totalFeesCents: number }

export interface AppDocument {
  id: string; type: DocType; url: string; mimeType: string; sizeBytes: number; status: DocStatus; reviewNote: string | null;
  reviewedAt: string | null; supersededAt: string | null; createdAt: string;
}
export interface AppEvent { id: string; kind: 'STATUS' | 'NOTE' | 'DOCUMENT'; fromStatus: string | null; toStatus: string | null; body: string | null; createdAt: string; internal?: boolean; authorName?: string | null }
export type ZoneRef = { id: string; code?: string; nameEn: string; nameAr: string };

export interface BrandApplicantView {
  id: string; code: string; status: BrandAppStatus; businessName: string; ownerName: string; phone: string; email: string;
  businessType: string; monthlyOrders: string; pickupAddress: string; pickupZone: ZoneRef | null; commercialRegNo: string | null; taxNumber: string | null;
  decisionReason: string | null; estimate: Estimate | null; submittedAt: string; createdAt: string;
  documents: AppDocument[]; requiredDocuments: DocType[]; missingDocuments: DocType[]; rejectedDocuments: DocType[];
  canEdit: boolean; canUpload: boolean; canResubmit: boolean; events: AppEvent[];
}

export interface HeroApplicantView {
  id: string; code: string; stage: HeroStage; name: string; phone: string; vehicleType: string; zone: ZoneRef | null;
  interviewAt: string | null; rejectReason: string | null; createdAt: string;
  documents: AppDocument[]; requiredDocuments: DocType[]; missingDocuments: DocType[]; rejectedDocuments: DocType[]; canUpload: boolean;
  training: { required: boolean; passed: boolean; bestScorePct: number; attemptsCount: number };
  events: AppEvent[];
}

export interface DocumentState { required: DocType[]; missing: DocType[]; rejected: DocType[]; allAccepted: boolean }

export interface BrandApplicationRow {
  id: string; code: string; status: BrandAppStatus; businessName: string; ownerName: string; phone: string; email: string; businessType: string; monthlyOrders: string;
  pickupAddress: string; pickupZoneId: string; pickupZone: ZoneRef; commercialRegNo: string | null; taxNumber: string | null; decisionReason: string | null;
  estimate: Estimate | null; referralCode: string | null; brandId: string | null; locale: 'ar' | 'en'; submittedAt: string; createdAt: string; reviewedAt: string | null;
}
export interface BrandApplicationDetail extends BrandApplicationRow {
  documents: AppDocument[]; documentState: DocumentState; events: AppEvent[];
  duplicates: Array<{ kind: 'APPLICATION' | 'BRAND'; id: string; code: string; name: string; status: string; fields: string[] }>;
  suggestedCode: string | null; defaultPlan: { id: string; name: string } | null;
  referral: { code: string; referrerType: PartyType; referrerId: string; status: ReferralStatus } | null;
}

export interface HeroCard {
  id: string; code: string; stage: HeroStage; name: string; phone: string; vehicleType: string; zone: ZoneRef; interviewAt: string | null; stageChangedAt: string;
  createdAt: string; courierId: string | null; referralCode: string | null;
  documents: { required: number; accepted: number; rejected: number; missing: number };
  training: { passed: boolean; bestScorePct: number; attemptsCount: number };
}
export interface HeroBoard { columns: Array<{ stage: OpenHeroStage; count: number; cards: HeroCard[] }>; counts: Partial<Record<HeroStage, number>> }
export interface HeroApplicationDetail {
  id: string; code: string; stage: HeroStage; name: string; phone: string; zoneId: string; vehicleType: string; nationalId: string | null; locale: 'ar' | 'en';
  interviewAt: string | null; rejectReason: string | null; referralCode: string | null; courierId: string | null; createdAt: string; stageChangedAt: string;
  zone: (ZoneRef & { hubId: string | null }) | null;
  documents: AppDocument[]; documentState: DocumentState; events: AppEvent[];
  training: { attemptsCount: number; passed: boolean; bestScorePct: number; lastAttemptAt: string | null; required: boolean; passMarkPct: number };
  canActivate: boolean;
  referral: { code: string; referrerType: PartyType; status: ReferralStatus } | null;
  courier: { id: string; code: string } | null;
}

export interface TrainingOverview {
  required: boolean; passMarkPct: number; questionsPerAttempt: number;
  modules: Array<{ id: string; titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; videoUrl: string | null; completed: boolean }>;
  quiz: { available: boolean; unlocked: boolean; passed: boolean; bestScorePct: number; attemptsCount: number; lastAttempt: { id: string; scorePct: number; passed: boolean; submittedAt: string } | null };
}
export interface QuizAttempt { attemptId: string; passMarkPct: number; questions: Array<{ id: string; textAr: string; textEn: string; options: Array<{ ar: string; en: string }> }> }
export interface QuizResult { attemptId: string; totalCount: number; correctCount: number; scorePct: number; passMarkPct: number; passed: boolean; review: Array<{ questionId: string; chosen: number; correctIndex: number; correct: boolean }> }

export interface TrainingModule { id: string; titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; videoUrl: string | null; sortOrder: number; isActive: boolean; questionsCount: number; createdAt: string }
export interface TrainingQuestion { id: string; moduleId: string | null; textAr: string; textEn: string; options: Array<{ ar: string; en: string }>; correctIndex: number; sortOrder: number; isActive: boolean }
export interface AttemptRow { id: string; name: string | null; code: string | null; courierId: string | null; heroApplicationId: string | null; totalCount: number; correctCount: number; scorePct: number; passMarkPct: number; passed: boolean; submittedAt: string }

export interface MyReferrals {
  enabled: boolean; code: string; links: { hero: string; brand: string };
  rules: { heroBonusCents: number; heroDeliveries: number; brandBonusCents: number; brandOrders: number };
  totals: { invited: number; joined: number; paid: number; earnedCents: number };
  referrals: Array<{ id: string; refereeType: PartyType; refereeName: string; status: ReferralStatus; progressCount: number; targetCount: number; bonusCents: number; createdAt: string; joinedAt: string | null; paidAt: string | null }>;
}
export interface ReferralRow {
  id: string; code: string; status: ReferralStatus;
  referrer: { type: PartyType; id: string; name: string | null; code: string | null };
  referee: { type: PartyType; name: string; brandId: string | null; courierId: string | null; brandApplicationId: string | null; heroApplicationId: string | null };
  progressCount: number; targetCount: number; bonusCents: number; ledgerReference: string | null; voidReason: string | null; createdAt: string; joinedAt: string | null; paidAt: string | null;
}

export interface GrowthSettings {
  signupEnabled: boolean; recruitmentEnabled: boolean; calculatorEnabled: boolean; calculatorPlanId: string; maxDocumentMb: number;
  trainingRequired: boolean; trainingPassMarkPct: number; trainingQuestionsPerAttempt: number;
  referralsEnabled: boolean; heroReferralBonusCents: number; heroReferralDeliveries: number; brandReferralBonusCents: number; brandReferralOrders: number;
}

/* ------------------------------------------------------------------ public API (applicant session in X-Applicant-Token) */

export const PUB = '/growth/public';
export type ApplicantKind = 'brand' | 'hero';

const TOKEN_KEY: Record<ApplicantKind, string> = { brand: 'gt.applicant.brand', hero: 'gt.applicant.hero' };
export const applicantToken = {
  get(kind: ApplicantKind): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY[kind]);
    } catch {
      return null;
    }
  },
  set(kind: ApplicantKind, token: string | null) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY[kind], token);
      else localStorage.removeItem(TOKEN_KEY[kind]);
    } catch {
      /* private mode: the session lasts for this page only */
    }
  },
};

/** Calls a public growth route; `applicant` adds that applicant's session token. */
export async function publicApi<T>(path: string, opts: Omit<RequestOptions, 'auth' | 'raw'> & { applicant?: ApplicantKind } = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.applicant) {
    const token = applicantToken.get(opts.applicant);
    if (token) headers['X-Applicant-Token'] = token;
  }
  let body: BodyInit | undefined;
  if (opts.body instanceof FormData) body = opts.body;
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}${buildQuery(opts.query)}`, { method: opts.method ?? 'GET', headers, body, signal: opts.signal });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(0, 'NETWORK', 'Network error — check your connection');
  }
  if (!res.ok) {
    let payload: { message?: string | string[]; code?: string; details?: unknown } = {};
    try {
      payload = await res.json();
    } catch {
      /* non-JSON error */
    }
    if (res.status === 401 && opts.applicant && payload.code === 'APPLICANT_SESSION_REQUIRED') applicantToken.set(opts.applicant, null);
    const message = Array.isArray(payload.message) ? payload.message.join(' · ') : payload.message ?? res.statusText;
    throw new ApiError(res.status, payload.code ?? String(res.status), message, payload.details);
  }
  return (await res.json()) as T;
}

/** Uploads one applicant document; returns the URL to submit with the form. */
export function uploadApplicantDocument(kind: ApplicantKind, file: File) {
  const form = new FormData();
  form.append('file', file);
  return publicApi<{ url: string; mimeType: string; sizeBytes: number }>(`${PUB}/uploads`, { method: 'POST', body: form, query: { flow: kind } });
}

/* ------------------------------------------------------------------ helpers */

/** Referral code carried by ?ref= (kept for the session so it survives a detour through /pricing). */
export function referralFromUrl(params: URLSearchParams): string {
  const fromUrl = params.get('ref')?.trim().toUpperCase() ?? '';
  try {
    if (fromUrl) sessionStorage.setItem('gt.ref', fromUrl);
    return fromUrl || sessionStorage.getItem('gt.ref') || '';
  } catch {
    return fromUrl;
  }
}

const ESTIMATE_KEY = 'gt.estimate';
export const estimateStore = {
  get(): Estimate | null {
    try {
      const raw = sessionStorage.getItem(ESTIMATE_KEY);
      return raw ? (JSON.parse(raw) as Estimate) : null;
    } catch {
      return null;
    }
  },
  set(e: Estimate | null) {
    try {
      if (e) sessionStorage.setItem(ESTIMATE_KEY, JSON.stringify(e));
      else sessionStorage.removeItem(ESTIMATE_KEY);
    } catch {
      /* ignore */
    }
  },
};
