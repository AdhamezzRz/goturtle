import { ApiProperty, ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class SlotDto {
  @ApiProperty() @IsString() @MaxLength(32) zoneId!: string;
  @ApiProperty({ example: '10:00', description: 'Start, Cairo time' }) @Matches(HHMM) start!: string;
  @ApiProperty({ example: '13:00', description: 'End, Cairo time (after the start)' }) @Matches(HHMM) end!: string;
  @ApiPropertyOptional({ default: 20, description: 'Parcels per day' }) @IsOptional() @IsInt() @Min(1) @Max(5000) capacity?: number;
  @ApiPropertyOptional({ default: 0, description: 'Extra price of this window (piasters, before VAT)' }) @IsOptional() @IsInt() @Min(0) @Max(1_000_000) priceCents?: number;
  @ApiPropertyOptional({ type: [Number], description: '0 = Sunday … 6 = Saturday; empty = every day' })
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  weekdays?: number[] | null;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateSlotDto extends PartialType(OmitType(SlotDto, ['zoneId'] as const)) {}

export class SlotDayDto {
  @ApiPropertyOptional({ description: 'Capacity for this day only (null = the slot default)' }) @IsOptional() @IsInt() @Min(0) @Max(5000) capacity?: number | null;
  @ApiPropertyOptional({ description: 'Close the window on this day' }) @IsOptional() @IsBoolean() isClosed?: boolean;
}

export class ListSlotsQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) zoneId?: string;
}

export class AvailabilityQuery {
  @ApiPropertyOptional({ description: 'Zone (or give orderId)' }) @IsOptional() @IsString() @MaxLength(32) zoneId?: string;
  @ApiPropertyOptional({ description: 'Order being booked: its zone is used' }) @IsOptional() @IsString() @MaxLength(32) orderId?: string;
  @ApiPropertyOptional({ example: '2026-12-08' }) @IsOptional() @Matches(DAY) from?: string;
  @ApiPropertyOptional({ default: 7 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) days?: number;
}

export class BookSlotDto {
  @ApiProperty() @IsString() @MaxLength(32) slotId!: string;
  @ApiProperty({ example: '2026-12-09' }) @Matches(DAY) day!: string;
}

export class BoardQuery {
  @ApiPropertyOptional({ example: '2026-12-08' }) @IsOptional() @Matches(DAY) day?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) zoneId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) hubId?: string;
}

export class SlotReportQuery {
  @ApiPropertyOptional() @IsOptional() @Matches(DAY) from?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(DAY) to?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) zoneId?: string;
}
