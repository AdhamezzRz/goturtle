import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
  ValidateNested,
} from 'class-validator';
import { FeesPayer, PaymentMethod, ServiceLevel } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';
import { WhChargeType, WhInboundStatus, WhMovementType, WhOrderStatus } from '../../db/schema';
import { AddressDto, MAX_COD_CENTS, RecipientDto } from '../orders/orders.dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;
const FILE_URL = /^(\/api\/v1\/files\/|https:\/\/)\S+$/;
const toBool = ({ value }: { value: unknown }) => (value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export const ADJUST_REASONS = ['CYCLE_COUNT', 'FOUND', 'LOST', 'CORRECTION'] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

// ------------------------------------------------------------------ warehouses & locations

export class CreateWarehouseDto {
  @ApiProperty({ description: 'The hub this warehouse lives in (one warehouse per hub)' }) @IsString() @MaxLength(32) hubId!: string;
  @ApiPropertyOptional({ example: 'WH-NSR', description: 'Defaults to WH-<hub code>' }) @IsOptional() @Transform(upper) @IsString() @Matches(CODE) @MaxLength(20) code?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) nameAr?: string;
}

export class UpdateWarehouseDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(120) nameAr?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateLocationDto {
  @ApiProperty({ example: 'A-01-03' }) @Transform(upper) @IsString() @Matches(CODE) @MaxLength(30) code!: string;
  @ApiPropertyOptional({ example: 'A' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(10) zone?: string;
  @ApiPropertyOptional({ example: '01' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(10) aisle?: string;
  @ApiPropertyOptional({ example: '03' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(10) bin?: string;
  @ApiPropertyOptional({ description: 'Walking order on the pick path (lower is picked first)' }) @IsOptional() @IsInt() @Min(0) @Max(1_000_000) pickSeq?: number;
}

export class GenerateLocationsDto {
  @ApiProperty({ example: 'A' }) @Transform(upper) @IsString() @Matches(/^[A-Z0-9]{1,4}$/) zone!: string;
  @ApiProperty({ example: 4, description: 'Number of aisles (01…)' }) @IsInt() @Min(1) @Max(40) aisles!: number;
  @ApiProperty({ example: 10, description: 'Bins per aisle (01…)' }) @IsInt() @Min(1) @Max(60) binsPerAisle!: number;
}

export class UpdateLocationDto {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000) pickSeq?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

// ------------------------------------------------------------------ products

export class DimensionsDto {
  @ApiProperty() @IsInt() @Min(1) @Max(500) l!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(500) w!: number;
  @ApiProperty() @IsInt() @Min(1) @Max(500) h!: number;
}

export class CreateProductDto {
  @ApiPropertyOptional({ description: 'Staff only: the brand that owns the product' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiProperty({ example: 'TSHIRT-BLK-M' }) @Transform(upper) @IsString() @Matches(CODE, { message: 'sku may contain letters, digits, dot, dash, slash and underscore' }) @MaxLength(60) sku!: string;
  @ApiProperty({ example: 'Black T-shirt (M)' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) name!: string;
  @ApiPropertyOptional({ nullable: true, example: '6221234567890' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) barcode?: string | null;
  @ApiPropertyOptional({ default: 500 }) @IsOptional() @IsInt() @Min(1) @Max(100_000) weightGrams?: number;
  @ApiPropertyOptional({ type: DimensionsDto, nullable: true }) @IsOptional() @IsObject() @ValidateNested() @Type(() => DimensionsDto) dimensionsCm?: DimensionsDto | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Matches(FILE_URL) @MaxLength(500) photoUrl?: string | null;
  @ApiPropertyOptional({ description: 'Selling price per unit (piasters)' }) @IsOptional() @IsInt() @Min(0) @Max(MAX_COD_CENTS) unitValueCents?: number;
  @ApiPropertyOptional({ description: 'Alert when available stock is at or below this (0 = no alert)' }) @IsOptional() @IsInt() @Min(0) @Max(1_000_000) lowStockThreshold?: number;
}

export class UpdateProductDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(200) name?: string;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) barcode?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(100_000) weightGrams?: number;
  @ApiPropertyOptional({ type: DimensionsDto, nullable: true }) @IsOptional() @IsObject() @ValidateNested() @Type(() => DimensionsDto) dimensionsCm?: DimensionsDto | null;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @IsString() @Matches(FILE_URL) @MaxLength(500) photoUrl?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(MAX_COD_CENTS) unitValueCents?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1_000_000) lowStockThreshold?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}

export class ProductListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional({ description: 'Only products at or below their low-stock threshold' }) @IsOptional() @Transform(toBool) @IsBoolean() lowStock?: boolean;
  @ApiPropertyOptional({ description: 'Include archived products' }) @IsOptional() @Transform(toBool) @IsBoolean() includeInactive?: boolean;
}

// ------------------------------------------------------------------ inbound

export class InboundItemDto {
  @ApiProperty() @IsString() @MaxLength(32) productId!: string;
  @ApiProperty({ example: 120 }) @IsInt() @Min(1) @Max(1_000_000) qty!: number;
}

export class CreateInboundDto {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiProperty() @IsString() @MaxLength(32) warehouseId!: string;
  @ApiPropertyOptional({ example: '2026-12-15' }) @IsOptional() @Matches(DAY, { message: 'expectedDate must be YYYY-MM-DD' }) expectedDate?: string;
  @ApiPropertyOptional({ description: "The brand's delivery note / waybill number" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) reference?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string;
  @ApiProperty({ type: [InboundItemDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => InboundItemDto) items!: InboundItemDto[];
}

export class ReceiveLineDto {
  @ApiProperty() @IsString() @MaxLength(32) productId!: string;
  @ApiProperty({ description: 'Sellable units counted in now (added to what was already counted)' }) @IsInt() @Min(0) @Max(1_000_000) receivedQty!: number;
  @ApiPropertyOptional({ description: 'Damaged units counted in now (go to quarantine)' }) @IsOptional() @IsInt() @Min(0) @Max(1_000_000) damagedQty?: number;
}

export class ReceiveInboundDto {
  @ApiProperty({ type: [ReceiveLineDto] }) @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto) lines!: ReceiveLineDto[];
  @ApiPropertyOptional({ description: 'Close the shipment: nothing more will be counted and the handling fee is charged' }) @IsOptional() @IsBoolean() complete?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class InboundListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
  @ApiPropertyOptional({ enum: WhInboundStatus }) @IsOptional() @IsIn([...WhInboundStatus]) status?: WhInboundStatus;
}

// ------------------------------------------------------------------ put-away, inventory, counts

export class PutAwayDto {
  @ApiProperty() @IsString() @MaxLength(32) warehouseId!: string;
  @ApiProperty() @IsString() @MaxLength(32) productId!: string;
  @ApiProperty({ description: 'Target bin: id or code (A-01-03)' }) @Transform(trim) @IsString() @MaxLength(32) location!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000) qty!: number;
}

export class WarehouseQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
}

export class StockListQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) productId?: string;
}

export class MovementListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) productId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
  @ApiPropertyOptional({ enum: WhMovementType }) @IsOptional() @IsIn([...WhMovementType]) type?: WhMovementType;
}

export class CountLineDto {
  @ApiProperty() @IsString() @MaxLength(32) productId!: string;
  @ApiProperty({ description: 'Bin id or code' }) @Transform(trim) @IsString() @MaxLength(32) location!: string;
  @ApiProperty({ description: 'Units physically counted in the bin' }) @IsInt() @Min(0) @Max(1_000_000) countedQty!: number;
}

export class StockCountDto {
  @ApiProperty() @IsString() @MaxLength(32) warehouseId!: string;
  @ApiProperty({ enum: ADJUST_REASONS }) @IsIn([...ADJUST_REASONS]) reason!: AdjustReason;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
  @ApiProperty({ type: [CountLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => CountLineDto) lines!: CountLineDto[];
}

export class DamageStockDto {
  @ApiProperty() @IsString() @MaxLength(32) warehouseId!: string;
  @ApiProperty() @IsString() @MaxLength(32) productId!: string;
  @ApiProperty({ description: 'Bin id or code the damaged units are in' }) @Transform(trim) @IsString() @MaxLength(32) location!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(1_000_000) qty!: number;
  @ApiProperty({ example: 'Crushed carton on shelf A-01-03' }) @Transform(trim) @IsString() @MinLength(3) @MaxLength(500) note!: string;
}

// ------------------------------------------------------------------ fulfilment orders

export class FulfillmentItemDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) productId?: string;
  @ApiPropertyOptional({ description: 'Alternative to productId' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(60) sku?: string;
  @ApiProperty({ example: 2 }) @IsInt() @Min(1) @Max(10_000) qty!: number;
}

export class CreateFulfillmentOrderDto {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional({ description: 'Defaults to the warehouse that has every item in stock' }) @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
  @ApiPropertyOptional({ nullable: true, description: "The brand's own order number (unique per brand)" }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) brandReference?: string | null;
  @ApiProperty({ type: RecipientDto }) @IsObject() @ValidateNested() @Type(() => RecipientDto) recipient!: RecipientDto;
  @ApiProperty({ type: AddressDto }) @IsObject() @ValidateNested() @Type(() => AddressDto) address!: AddressDto;
  @ApiPropertyOptional({ enum: PaymentMethod, default: 'COD' }) @IsOptional() @IsIn(Object.values(PaymentMethod)) paymentMethod?: PaymentMethod;
  @ApiProperty({ example: 125000, description: 'COD amount in piasters (0 for prepaid)' }) @IsInt() @Min(0) @Max(MAX_COD_CENTS) codAmountCents!: number;
  @ApiPropertyOptional({ enum: ServiceLevel, default: 'STANDARD' }) @IsOptional() @IsIn(Object.values(ServiceLevel)) serviceLevel?: ServiceLevel;
  @ApiPropertyOptional({ nullable: true }) @IsOptional() @Matches(DAY, { message: 'scheduledDate must be YYYY-MM-DD' }) scheduledDate?: string | null;
  @ApiPropertyOptional({ enum: FeesPayer }) @IsOptional() @IsIn(Object.values(FeesPayer)) feesPaidBy?: FeesPayer;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allowOpening?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isFragile?: boolean;
  @ApiPropertyOptional({ nullable: true, description: 'Visible to the hero' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string | null;
  @ApiProperty({ type: [FulfillmentItemDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => FulfillmentItemDto) items!: FulfillmentItemDto[];
}

export class FulfillmentListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
  @ApiPropertyOptional({ enum: WhOrderStatus }) @IsOptional() @IsIn([...WhOrderStatus]) status?: WhOrderStatus;
}

export class PickLineDto {
  @ApiProperty() @IsString() @MaxLength(32) allocationId!: string;
  @ApiPropertyOptional({ description: 'Defaults to everything left on the line' }) @IsOptional() @IsInt() @Min(1) @Max(10_000) qty?: number;
}

export class PickDto {
  @ApiPropertyOptional({ type: [PickLineDto], description: 'Omit to confirm the whole pick list' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PickLineDto) lines?: PickLineDto[];
}

export class PackScanDto {
  @ApiProperty({ description: 'SKU or barcode scanned at the packing bench' }) @Transform(trim) @IsString() @MaxLength(60) code!: string;
  @ApiProperty() @IsInt() @Min(1) @Max(10_000) qty!: number;
}

export class PackDto {
  @ApiPropertyOptional({ type: [PackScanDto], description: 'What was scanned into the parcel; must match the order exactly. Omit to confirm without scanning.' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => PackScanDto) scans?: PackScanDto[];
  @ApiPropertyOptional({ description: 'Packed parcel weight (defaults to the sum of the product weights)' }) @IsOptional() @IsInt() @Min(1) @Max(100_000) weightGrams?: number;
}

export class ReturnLineDto {
  @ApiProperty() @IsString() @MaxLength(32) productId!: string;
  @ApiProperty({ description: 'Units going back to sellable stock' }) @IsInt() @Min(0) @Max(10_000) restockQty!: number;
  @ApiPropertyOptional({ description: 'Units that came back damaged' }) @IsOptional() @IsInt() @Min(0) @Max(10_000) damagedQty?: number;
}

export class ReturnToStockDto {
  @ApiProperty({ type: [ReturnLineDto] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => ReturnLineDto) lines!: ReturnLineDto[];
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class CancelFulfillmentDto {
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) reason?: string;
}

// ------------------------------------------------------------------ charges

export class ChargeListQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional({ enum: WhChargeType }) @IsOptional() @IsIn([...WhChargeType]) type?: WhChargeType;
}

export class RunStorageDto {
  @ApiPropertyOptional({ example: '2026-12-07', description: 'Cairo day to charge (defaults to yesterday)' }) @IsOptional() @Matches(DAY, { message: 'day must be YYYY-MM-DD' }) day?: string;
}

export class BrandQuery {
  @ApiPropertyOptional({ description: 'Staff only' }) @IsOptional() @IsString() @MaxLength(32) brandId?: string;
}
