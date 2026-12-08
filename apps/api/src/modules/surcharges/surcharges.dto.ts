import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { ServiceLevel, SurchargeEffect } from '@goturtle/shared';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LEVELS = Object.values(ServiceLevel);

export class SurchargeRuleDto {
  @ApiProperty({ example: 'WHITE-FRIDAY' }) @IsString() @MinLength(2) @MaxLength(30) @Matches(/^[A-Za-z0-9_-]+$/) code!: string;
  @ApiProperty({ example: 'White Friday peak' }) @IsString() @MinLength(2) @MaxLength(120) nameEn!: string;
  @ApiProperty({ example: 'زيادة الوايت فرايداي' }) @IsString() @MinLength(2) @MaxLength(120) nameAr!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string | null;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
  @ApiPropertyOptional({ default: 0, description: 'Higher runs first' }) @IsOptional() @IsInt() @Min(0) @Max(10_000) priority?: number;
  @ApiProperty({ enum: Object.values(SurchargeEffect) }) @IsIn(Object.values(SurchargeEffect)) effect!: SurchargeEffect;
  @ApiPropertyOptional({ description: 'FLAT: piasters added per order', example: 1000 }) @IsOptional() @IsInt() @Min(0) @Max(10_000_000) amountCents?: number;
  @ApiPropertyOptional({ description: 'BP: basis points of the base shipping fee', example: 1500 }) @IsOptional() @IsInt() @Min(0) @Max(50_000) bp?: number;
  @ApiPropertyOptional({ default: false, description: 'When it applies, lower-priority rules are ignored' }) @IsOptional() @IsBoolean() exclusive?: boolean;
  @ApiPropertyOptional({ example: '2026-11-20' }) @IsOptional() @Matches(DAY) dateFrom?: string | null;
  @ApiPropertyOptional({ example: '2026-11-30' }) @IsOptional() @Matches(DAY) dateTo?: string | null;
  @ApiPropertyOptional({ type: [Number], description: '0 = Sunday … 6 = Saturday' })
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  weekdays?: number[] | null;
  @ApiPropertyOptional({ description: 'Cairo hour the window opens (0–23)' }) @IsOptional() @IsInt() @Min(0) @Max(23) hourFrom?: number | null;
  @ApiPropertyOptional({ description: 'Cairo hour the window closes (0–24, exclusive)' }) @IsOptional() @IsInt() @Min(0) @Max(24) hourTo?: number | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) zoneIds?: string[] | null;
  @ApiPropertyOptional({ enum: LEVELS, isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsIn(LEVELS, { each: true }) serviceLevels?: string[] | null;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) brandIds?: string[] | null;
  @ApiPropertyOptional({ description: "Busy rule: applies when today's orders in the zone reach this number" }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000) minLoad?: number | null;
  @ApiPropertyOptional({ description: 'Share of this surcharge paid to the delivering hero, basis points (empty = the default setting)' })
  @IsOptional() @IsInt() @Min(0) @Max(10_000)
  heroShareBp?: number | null;
}

export class UpdateSurchargeRuleDto extends PartialType(SurchargeRuleDto) {}

export class SimulateSurchargeDto {
  @ApiProperty() @IsString() @MaxLength(32) zoneId!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional({ enum: LEVELS, default: 'STANDARD' }) @IsOptional() @IsIn(LEVELS) serviceLevel?: ServiceLevel;
  @ApiPropertyOptional({ example: '2026-11-27', description: 'Cairo day (default today)' }) @IsOptional() @Matches(DAY) date?: string;
  @ApiPropertyOptional({ description: 'Cairo hour 0–23 (default now)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(23) hour?: number;
  @ApiPropertyOptional({ description: "Pretend this many orders were created today in the zone (default: the real count)" })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1_000_000)
  load?: number;
  @ApiPropertyOptional({ default: 1000 }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000) weightGrams?: number;
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @IsInt() @Min(0) @Max(1_000_000_000) codAmountCents?: number;
  @ApiPropertyOptional({ description: 'Include rules that are switched off (to test a draft rule)', default: false }) @IsOptional() @IsBoolean() includeInactive?: boolean;
}
