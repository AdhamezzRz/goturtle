import type {
  APPLICATION_DOC_STATUSES, APPLICATION_DOC_TYPES, APPLICATION_OWNER_TYPES, BRAND_APPLICATION_STATUSES, HERO_APPLICATION_STAGES,
  REFERRAL_PARTY_TYPES, REFERRAL_STATUSES,
} from '../../db/schema';

export type BrandApplicationStatus = (typeof BRAND_APPLICATION_STATUSES)[number];
export type HeroApplicationStage = (typeof HERO_APPLICATION_STAGES)[number];
export type ApplicationOwnerType = (typeof APPLICATION_OWNER_TYPES)[number];
export type ApplicationDocType = (typeof APPLICATION_DOC_TYPES)[number];
export type ApplicationDocStatus = (typeof APPLICATION_DOC_STATUSES)[number];
export type ReferralPartyType = (typeof REFERRAL_PARTY_TYPES)[number];
export type ReferralStatus = (typeof REFERRAL_STATUSES)[number];

export const BUSINESS_TYPES = ['FASHION', 'BEAUTY', 'ELECTRONICS', 'HOME', 'FOOD', 'BOOKS_GIFTS', 'HEALTH', 'OTHER'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/** Monthly order volume buckets asked at signup. */
export const VOLUME_BUCKETS = ['LT_50', '50_200', '200_1000', 'GT_1000'] as const;
export type VolumeBucket = (typeof VOLUME_BUCKETS)[number];

/** Industry text stored on the brand when an application is approved. */
export const BUSINESS_TYPE_LABEL: Record<BusinessType, string> = {
  FASHION: 'Fashion', BEAUTY: 'Beauty', ELECTRONICS: 'Electronics', HOME: 'Home & decor', FOOD: 'Food',
  BOOKS_GIFTS: 'Books & gifts', HEALTH: 'Health', OTHER: 'Other',
};

/** Documents each kind of applicant must upload (every one is required). */
export const BRAND_DOC_TYPES: ApplicationDocType[] = ['COMMERCIAL_REGISTER', 'TAX_CARD', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK'];
export const HERO_DOC_TYPES: ApplicationDocType[] = ['NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'DRIVING_LICENSE', 'VEHICLE_LICENSE', 'CRIMINAL_RECORD', 'PERSONAL_PHOTO'];
/** Heroes on foot or on a bicycle have no licences to show. */
export const NO_LICENCE_VEHICLES = ['BICYCLE', 'ON_FOOT'];

export function requiredDocs(owner: ApplicationOwnerType, vehicleType?: string | null): ApplicationDocType[] {
  if (owner === 'BRAND') return BRAND_DOC_TYPES;
  return vehicleType && NO_LICENCE_VEHICLES.includes(vehicleType) ? HERO_DOC_TYPES.filter((d) => d !== 'DRIVING_LICENSE' && d !== 'VEHICLE_LICENSE') : HERO_DOC_TYPES;
}

/** Applicants may only upload scans and photos. */
export const DOCUMENT_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
/** Storage folders used for applicant uploads (see StorageService). */
export const UPLOAD_PURPOSE: Record<ApplicationOwnerType, string> = { BRAND: 'kyc_document', HERO: 'courier_document' };
export const UPLOAD_URL = /^\/api\/v1\/files\/(kyc_document|courier_document)\/\d{4}-\d{2}\/[a-z0-9]+\.[a-z]+$/;

/** Recruitment pipeline order; ACTIVATED / REJECTED are final. */
export const HERO_PIPELINE: HeroApplicationStage[] = ['APPLIED', 'DOCS_CHECKED', 'INTERVIEW', 'TRAINING'];
export const HERO_OPEN_STAGES = HERO_PIPELINE;
export const BRAND_OPEN_STATUSES: BrandApplicationStatus[] = ['SUBMITTED', 'CHANGES_REQUESTED'];

/** Wording used in the SMS sent to applicants (application_update template). */
export const BRAND_STATUS_PHRASE: Record<Exclude<BrandApplicationStatus, 'SUBMITTED'>, { ar: string; en: string }> = {
  CHANGES_REQUESTED: { ar: 'محتاج تعديل', en: 'needs changes' },
  APPROVED: { ar: 'اتقبل وحسابك اتفعّل', en: 'was approved and your account is active' },
  REJECTED: { ar: 'للأسف اترفض', en: 'was not accepted' },
};
export const HERO_STAGE_PHRASE: Record<Exclude<HeroApplicationStage, 'APPLIED'>, { ar: string; en: string }> = {
  DOCS_CHECKED: { ar: 'مستنداته اتراجعت', en: 'passed the document check' },
  INTERVIEW: { ar: 'وصل لمرحلة المقابلة', en: 'moved to the interview stage' },
  TRAINING: { ar: 'وصل لمرحلة التدريب', en: 'moved to training' },
  ACTIVATED: { ar: 'اتقبل وحسابك اتفعّل', en: 'was accepted and your account is active' },
  REJECTED: { ar: 'للأسف اترفض', en: 'was not accepted' },
};

export const APPLICANT_TOKEN_HEADER = 'x-applicant-token';
