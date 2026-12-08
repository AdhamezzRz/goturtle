import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
  ValidateIf, ValidateNested,
} from 'class-validator';
import { EmploymentType, ServiceLevel, VehicleType } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';
import { PASSWORD_RULE } from '../auth/auth.dto';
import {
  APPLICATION_DOC_TYPES, BRAND_APPLICATION_STATUSES, HERO_APPLICATION_STAGES, REFERRAL_PARTY_TYPES, REFERRAL_STATUSES,
} from '../../db/schema';
import {
  BUSINESS_TYPES, UPLOAD_URL, VOLUME_BUCKETS,
  type ApplicationDocType, type BrandApplicationStatus, type BusinessType, type HeroApplicationStage, type ReferralPartyType, type ReferralStatus,
  type VolumeBucket,
} from './growth.constants';

const REFERRAL_CODE = /^[A-Za-z0-9]{4,16}$/;
const OTP = /^\d{4,8}$/;

// ------------------------------------------------------------------ shared

export class RequestOtpDto {
  @ApiProperty({ example: '01012345678' }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty({ enum: ['brand-signup', 'hero-signup', 'hero-login'] }) @IsIn(['brand-signup', 'hero-signup', 'hero-login']) flow!: 'brand-signup' | 'hero-signup' | 'hero-login';
  @ApiPropertyOptional({ enum: ['ar', 'en'] }) @IsOptional() @IsIn(['ar', 'en']) locale?: 'ar' | 'en';
}

export class DocumentInputDto {
  @ApiProperty({ enum: APPLICATION_DOC_TYPES }) @IsIn(APPLICATION_DOC_TYPES as unknown as string[]) type!: ApplicationDocType;
  @ApiProperty({ description: 'URL returned by POST /growth/public/uploads' })
  @IsString()
  @MaxLength(500)
  @Matches(UPLOAD_URL, { message: 'url must be a file uploaded through the application form' })
  url!: string;
}

export class ReviewDocumentDto {
  @ApiProperty({ enum: ['ACCEPTED', 'REJECTED'] }) @IsIn(['ACCEPTED', 'REJECTED']) status!: 'ACCEPTED' | 'REJECTED';
  @ApiPropertyOptional({ description: 'Required when rejecting: shown to the applicant' }) @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class NoteDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(2000) body!: string;
}

export class ReasonDto {
  @ApiProperty({ description: 'Shown to the applicant' }) @IsString() @MinLength(5) @MaxLength(1000) reason!: string;
}

// ------------------------------------------------------------------ calculator

export class CalculatorQuoteDto {
  @ApiPropertyOptional({ description: 'Where we collect the parcel from' }) @IsOptional() @IsString() @MaxLength(32) pickupZoneId?: string;
  @ApiProperty({ description: 'Where the parcel goes' }) @IsString() @MaxLength(32) deliveryZoneId!: string;
  @ApiProperty({ example: 1000 }) @IsInt() @Min(1) @Max(100_000) weightGrams!: number;
  @ApiProperty({ example: 50000, description: 'Cash to collect from the recipient (piasters); 0 = already paid' }) @IsInt() @Min(0) @Max(100_000_000) codAmountCents!: number;
  @ApiPropertyOptional({ enum: Object.values(ServiceLevel), default: 'STANDARD' }) @IsOptional() @IsIn(Object.values(ServiceLevel)) serviceLevel?: ServiceLevel;
}

export class EstimateDto {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(32) pickupZoneId?: string | null;
  @ApiProperty() @IsString() @MaxLength(32) deliveryZoneId!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(100_000) weightGrams!: number;
  @ApiProperty() @IsInt() @Min(0) @Max(100_000_000) codAmountCents!: number;
  @ApiProperty({ enum: Object.values(ServiceLevel) }) @IsIn(Object.values(ServiceLevel)) serviceLevel!: ServiceLevel;
  @ApiProperty() @IsInt() @Min(0) @Max(100_000_000) totalFeesCents!: number;
}

// ------------------------------------------------------------------ brand applications

export class CreateBrandApplicationDto {
  @ApiProperty({ example: 'Lotus Home' }) @IsString() @MinLength(2) @MaxLength(150) businessName!: string;
  @ApiProperty({ example: 'Sara Adel' }) @IsString() @MinLength(2) @MaxLength(120) ownerName!: string;
  @ApiProperty({ example: '01012345678' }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty({ description: 'Code sent by POST /growth/public/otp (flow brand-signup)' }) @Matches(OTP, { message: 'otp must be the code we sent by SMS' }) otp!: string;
  @ApiProperty({ example: 'sara@lotus.eg' }) @IsEmail() @MaxLength(191) email!: string;
  @ApiProperty({ description: 'At least 8 characters with letters and numbers' })
  @IsString()
  @Matches(PASSWORD_RULE, { message: 'Password must be at least 8 characters and contain letters and numbers' })
  password!: string;
  @ApiProperty({ enum: BUSINESS_TYPES }) @IsIn(BUSINESS_TYPES as unknown as string[]) businessType!: BusinessType;
  @ApiProperty({ enum: VOLUME_BUCKETS }) @IsIn(VOLUME_BUCKETS as unknown as string[]) monthlyOrders!: VolumeBucket;
  @ApiProperty({ example: '12 Brazil St, Zamalek' }) @IsString() @MinLength(5) @MaxLength(500) pickupAddress!: string;
  @ApiProperty() @IsString() @MaxLength(32) pickupZoneId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) commercialRegNo?: string;
  @ApiPropertyOptional({ description: 'Tax registration number (9 digits, dashes allowed)' })
  @IsOptional()
  @Matches(/^[0-9][0-9-]{7,14}$/, { message: 'taxNumber must be the 9-digit tax registration number' })
  taxNumber?: string;
  @ApiProperty({ type: [DocumentInputDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(12) @ValidateNested({ each: true }) @Type(() => DocumentInputDto) documents!: DocumentInputDto[];
  @ApiPropertyOptional() @IsOptional() @Matches(REFERRAL_CODE, { message: 'referralCode is not valid' }) referralCode?: string;
  @ApiPropertyOptional({ type: EstimateDto }) @IsOptional() @ValidateNested() @Type(() => EstimateDto) estimate?: EstimateDto;
  @ApiPropertyOptional({ enum: ['ar', 'en'] }) @IsOptional() @IsIn(['ar', 'en']) locale?: 'ar' | 'en';
}

export class UpdateBrandApplicationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(150) businessName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(120) ownerName?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(191) email?: string;
  @ApiPropertyOptional({ enum: BUSINESS_TYPES }) @IsOptional() @IsIn(BUSINESS_TYPES as unknown as string[]) businessType?: BusinessType;
  @ApiPropertyOptional({ enum: VOLUME_BUCKETS }) @IsOptional() @IsIn(VOLUME_BUCKETS as unknown as string[]) monthlyOrders?: VolumeBucket;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(5) @MaxLength(500) pickupAddress?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) pickupZoneId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) commercialRegNo?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[0-9][0-9-]{7,14}$/, { message: 'taxNumber must be the 9-digit tax registration number' }) taxNumber?: string;
}

export class ApplicantLoginDto {
  @ApiProperty({ example: '01012345678' }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) password!: string;
}

export class ListBrandApplicationsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: BRAND_APPLICATION_STATUSES }) @IsOptional() @IsIn(BRAND_APPLICATION_STATUSES as unknown as string[]) status?: BrandApplicationStatus;
}

export class ApproveBrandApplicationDto {
  @ApiPropertyOptional({ example: 'LOTUS', description: 'Brand code printed on labels; generated from the name when omitted' })
  @IsOptional()
  @Matches(/^[A-Za-z0-9]{2,12}$/, { message: 'code must be 2–12 letters or digits' })
  code?: string;
  @ApiPropertyOptional({ description: 'Defaults to the default pricing plan' }) @IsOptional() @IsString() @MaxLength(32) pricingPlanId?: string;
}

// ------------------------------------------------------------------ hero applications

export class CreateHeroApplicationDto {
  @ApiProperty({ example: 'Omar Hamdy' }) @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @ApiProperty({ example: '01098765432' }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty({ description: 'Code sent by POST /growth/public/otp (flow hero-signup)' }) @Matches(OTP, { message: 'otp must be the code we sent by SMS' }) otp!: string;
  @ApiProperty({ description: 'The area the applicant wants to deliver in' }) @IsString() @MaxLength(32) zoneId!: string;
  @ApiProperty({ enum: Object.values(VehicleType) }) @IsIn(Object.values(VehicleType)) vehicleType!: VehicleType;
  @ApiPropertyOptional({ example: '29501011234567' }) @IsOptional() @Matches(/^\d{14}$/, { message: 'nationalId must be exactly 14 digits' }) nationalId?: string;
  @ApiProperty({ type: [DocumentInputDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(12) @ValidateNested({ each: true }) @Type(() => DocumentInputDto) documents!: DocumentInputDto[];
  @ApiPropertyOptional() @IsOptional() @Matches(REFERRAL_CODE, { message: 'referralCode is not valid' }) referralCode?: string;
  @ApiPropertyOptional({ enum: ['ar', 'en'] }) @IsOptional() @IsIn(['ar', 'en']) locale?: 'ar' | 'en';
}

export class HeroApplicantLoginDto {
  @ApiProperty({ example: '01098765432' }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty({ description: 'Code sent by POST /growth/public/otp (flow hero-login)' }) @Matches(OTP, { message: 'otp must be the code we sent by SMS' }) otp!: string;
}

export class ListHeroApplicationsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: HERO_APPLICATION_STAGES }) @IsOptional() @IsIn(HERO_APPLICATION_STAGES as unknown as string[]) stage?: HeroApplicationStage;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) zoneId?: string;
}

export class MoveHeroStageDto {
  @ApiProperty({ enum: ['APPLIED', 'DOCS_CHECKED', 'INTERVIEW', 'TRAINING'] }) @IsIn(['APPLIED', 'DOCS_CHECKED', 'INTERVIEW', 'TRAINING']) stage!: 'APPLIED' | 'DOCS_CHECKED' | 'INTERVIEW' | 'TRAINING';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional({ description: 'Interview date & time (when moving to INTERVIEW)' }) @IsOptional() @IsISO8601() interviewAt?: string;
}

export class ActivateHeroDto {
  @ApiProperty({ enum: Object.values(EmploymentType) }) @IsIn(Object.values(EmploymentType)) employmentType!: EmploymentType;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) homeHubId?: string;
  @ApiPropertyOptional({ description: 'Required (> 0) for SHIFT heroes' }) @IsOptional() @IsInt() @Min(0) @Max(100_000) hourlyRateCents?: number;
  @ApiPropertyOptional({ description: 'Activate even though the training quiz was not passed (the reason is audited)' }) @IsOptional() @IsString() @MinLength(5) @MaxLength(500) trainingWaiverReason?: string;
}

// ------------------------------------------------------------------ training

export class TrainingOptionDto {
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) ar!: string;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(200) en!: string;
}

export class TrainingModuleDto {
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(200) titleAr!: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(200) titleEn!: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(20_000) bodyAr!: string;
  @ApiProperty() @IsString() @MinLength(2) @MaxLength(20_000) bodyEn!: string;
  @ApiPropertyOptional({ nullable: true, description: 'https link to a video (YouTube, Drive …)' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @Matches(/^https:\/\/\S+$/, { message: 'videoUrl must be an https link' })
  @MaxLength(500)
  videoUrl?: string | null;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateTrainingModuleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(200) titleAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(200) titleEn?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(20_000) bodyAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(2) @MaxLength(20_000) bodyEn?: string;
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @Matches(/^https:\/\/\S+$/, { message: 'videoUrl must be an https link' })
  @MaxLength(500)
  videoUrl?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class TrainingQuestionDto {
  @ApiPropertyOptional({ nullable: true, description: 'The module this question checks (optional)' }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(32) moduleId?: string | null;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) textAr!: string;
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(500) textEn!: string;
  @ApiProperty({ type: [TrainingOptionDto] }) @IsArray() @ArrayMinSize(2) @ArrayMaxSize(6) @ValidateNested({ each: true }) @Type(() => TrainingOptionDto) options!: TrainingOptionDto[];
  @ApiProperty({ description: 'Index of the right answer in options' }) @IsInt() @Min(0) @Max(5) correctIndex!: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateTrainingQuestionDto {
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(32) moduleId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(3) @MaxLength(500) textAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(3) @MaxLength(500) textEn?: string;
  @ApiPropertyOptional({ type: [TrainingOptionDto] }) @IsOptional() @IsArray() @ArrayMinSize(2) @ArrayMaxSize(6) @ValidateNested({ each: true }) @Type(() => TrainingOptionDto) options?: TrainingOptionDto[];
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(5) correctIndex?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(10_000) sortOrder?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SubmitAttemptDto {
  @ApiProperty({ type: [Number], description: 'Chosen option index per question, in the order the questions were given (-1 = skipped)' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsInt({ each: true })
  @Min(-1, { each: true })
  @Max(5, { each: true })
  answers!: number[];
}

export class ListAttemptsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['true', 'false'] }) @IsOptional() @IsIn(['true', 'false']) passed?: 'true' | 'false';
}

// ------------------------------------------------------------------ referrals

export class ListReferralsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: REFERRAL_STATUSES }) @IsOptional() @IsIn(REFERRAL_STATUSES as unknown as string[]) status?: ReferralStatus;
  @ApiPropertyOptional({ enum: REFERRAL_PARTY_TYPES }) @IsOptional() @IsIn(REFERRAL_PARTY_TYPES as unknown as string[]) referrerType?: ReferralPartyType;
  @ApiPropertyOptional({ enum: REFERRAL_PARTY_TYPES }) @IsOptional() @IsIn(REFERRAL_PARTY_TYPES as unknown as string[]) refereeType?: ReferralPartyType;
}
