import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { PageQuery } from '../../common/pagination';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Uploaded file URLs (/api/v1/files/…) or https links. */
const PHOTO_URL = /^(\/api\/v1\/files\/|https:\/\/)\S+$/;

export const LEAVE_WITH_VALUES = ['NONE', 'DOORMAN', 'NEIGHBOUR'];
export const TIME_WINDOW_VALUES = ['ANY', 'MORNING', 'AFTERNOON', 'EVENING'];
export const RETURN_REASONS = ['DAMAGED', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'SIZE_FIT', 'MISSING_PARTS', 'CHANGED_MIND', 'OTHER'] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];
export const RETURN_TYPES = ['RETURN', 'EXCHANGE'] as const;
export type ReturnType = (typeof RETURN_TYPES)[number];
export const RETURN_STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED', 'COMPLETED'] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];
export const FEE_PAYERS = ['BRAND', 'CUSTOMER'] as const;
export type ReturnFeePayer = (typeof FEE_PAYERS)[number];

// ------------------------------------------------------------------ messaging

export class DeliveryStatsQuery {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Cairo day, default 6 days ago' }) @IsOptional() @Matches(DAY, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-07', description: 'Cairo day, default today' }) @IsOptional() @Matches(DAY, { message: 'to must be YYYY-MM-DD' }) to?: string;
}

export class OptOutDto {
  @ApiProperty({ example: '01012345678' }) @IsString() @MaxLength(20) phone!: string;
  @ApiPropertyOptional({ example: 'Asked by phone to stop messages' }) @IsOptional() @IsString() @MaxLength(300) note?: string;
}

// ------------------------------------------------------------------ delivery preferences

export class DeliveryPreferencesDto {
  @ApiPropertyOptional({ enum: LEAVE_WITH_VALUES, default: 'NONE' }) @IsOptional() @IsIn(LEAVE_WITH_VALUES) leaveWith?: string;
  @ApiPropertyOptional({ example: 'Am Sayed', description: 'Required when leaveWith is DOORMAN or NEIGHBOUR' }) @IsOptional() @IsString() @MaxLength(100) leaveWithName?: string;
  @ApiPropertyOptional({ example: 'Behind the green door on the roof' }) @IsOptional() @IsString() @MaxLength(200) safePlaceNote?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() callBeforeArrival?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() doNotRingBell?: boolean;
  @ApiPropertyOptional({ enum: TIME_WINDOW_VALUES, default: 'ANY' }) @IsOptional() @IsIn(TIME_WINDOW_VALUES) timeWindow?: string;
  @ApiPropertyOptional({ example: '01112345678' }) @IsOptional() @IsString() @MaxLength(20) altPhone?: string;
  @ApiPropertyOptional({ example: 'Next to Seoudi market' }) @IsOptional() @IsString() @MaxLength(200) landmark?: string;
  @ApiPropertyOptional({ description: 'Remember these choices for the next order (default true for customers)' }) @IsOptional() @IsBoolean() remember?: boolean;
}

// ------------------------------------------------------------------ returns

export class CreateReturnRequestDto {
  @ApiProperty({ enum: RETURN_TYPES }) @IsIn(RETURN_TYPES as unknown as string[]) type!: ReturnType;
  @ApiProperty({ enum: RETURN_REASONS }) @IsIn(RETURN_REASONS as unknown as string[]) reason!: ReturnReason;
  @ApiPropertyOptional({ example: 'The zip is broken' }) @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional({ type: [String], description: 'Up to 4 uploaded photo URLs (/api/v1/files/…)' })
  @IsOptional() @IsArray() @ArrayMaxSize(4) @IsString({ each: true }) @MaxLength(500, { each: true }) @Matches(PHOTO_URL, { each: true, message: 'photos must be uploaded file URLs' }) photos?: string[];
}

export class ReturnDecisionDto {
  @ApiPropertyOptional({ example: 'Approved — please keep the original box' }) @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class RejectReturnDto {
  @ApiProperty({ example: 'Hygiene products cannot be returned once opened' }) @IsString() @MinLength(3) @MaxLength(500) note!: string;
}

export class ReturnListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: RETURN_STATUSES }) @IsOptional() @IsIn(RETURN_STATUSES as unknown as string[]) status?: ReturnStatus;
  @ApiPropertyOptional({ enum: RETURN_TYPES }) @IsOptional() @IsIn(RETURN_TYPES as unknown as string[]) type?: ReturnType;
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
}

export class ReturnPolicyQuery {
  @ApiPropertyOptional({ description: 'Staff only: the brand to look at' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
}

export class ReturnPolicyDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
  @ApiPropertyOptional({ minimum: 1, maximum: 90 }) @IsOptional() @IsInt() @Min(1) @Max(90) windowDays?: number;
  @ApiPropertyOptional({ enum: RETURN_REASONS, isArray: true })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsIn(RETURN_REASONS as unknown as string[], { each: true }) allowedReasons?: ReturnReason[];
  @ApiPropertyOptional({ enum: FEE_PAYERS }) @IsOptional() @IsIn(FEE_PAYERS as unknown as string[]) feePayer?: ReturnFeePayer;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() exchangeAllowed?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() autoApprove?: boolean;
  @ApiPropertyOptional({ description: 'Staff only: the brand to change' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
}

// ------------------------------------------------------------------ WhatsApp bot

export class BotSimulateDto {
  @ApiProperty({ example: '01012345678', description: 'The customer phone to talk as' }) @IsString() @MaxLength(20) phone!: string;
  @ApiProperty({ example: 'track' }) @IsString() @MinLength(1) @MaxLength(1000) text!: string;
}

export class BotResetDto {
  @ApiProperty({ example: '01012345678' }) @IsString() @MaxLength(20) phone!: string;
}

export class BotSessionsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['WHATSAPP', 'SIMULATOR'] }) @IsOptional() @IsIn(['WHATSAPP', 'SIMULATOR']) channel?: 'WHATSAPP' | 'SIMULATOR';
}

// ------------------------------------------------------------------ brand insights

export class InsightsQuery {
  @ApiPropertyOptional({ example: '2026-11-08', description: 'Orders created on/after this Cairo day (default 29 days ago)' }) @IsOptional() @Matches(DAY, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-07', description: 'Orders created on/before this Cairo day (default today)' }) @IsOptional() @Matches(DAY, { message: 'to must be YYYY-MM-DD' }) to?: string;
  @ApiPropertyOptional({ description: 'Staff only: the brand to look at' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
}
