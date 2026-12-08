import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PricingTier } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';
import { LhManifestStatus } from '../../db/schema';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const PLATE = /^[\p{L}\p{N} -]+$/u;

export class ManifestListQuery extends PageQuery {
  @ApiPropertyOptional({ enum: LhManifestStatus }) @IsOptional() @IsIn(LhManifestStatus) status?: LhManifestStatus;
  @ApiPropertyOptional({ description: 'Manifests leaving or arriving at this hub' }) @IsOptional() @IsString() @MaxLength(32) hubId?: string;
  @ApiPropertyOptional({ enum: ['outbound', 'inbound'], description: 'With hubId: only manifests leaving (outbound) or arriving (inbound)' })
  @IsOptional() @IsIn(['outbound', 'inbound']) direction?: 'outbound' | 'inbound';
  @ApiPropertyOptional({ description: 'City filter: manifests from or to a metro (Greater Cairo, Alexandria …)' }) @IsOptional() @IsString() @MaxLength(32) metroId?: string;
}

export class CandidatesQuery {
  @ApiPropertyOptional({ description: 'Origin hub (defaults to the operator’s hub)' }) @IsOptional() @IsString() @MaxLength(32) hubId?: string;
  @ApiPropertyOptional({ description: 'Only parcels whose delivery zone is served by this hub' }) @IsOptional() @IsString() @MaxLength(32) destHubId?: string;
  @ApiPropertyOptional({ description: 'City filter: only parcels going to this metro' }) @IsOptional() @IsString() @MaxLength(32) metroId?: string;
}

export class CreateManifestDto {
  @ApiPropertyOptional({ description: 'Loading hub (defaults to the operator’s hub)' }) @IsOptional() @IsString() @MaxLength(32) originHubId?: string;
  @ApiProperty({ description: 'Unloading hub' }) @IsString() @MaxLength(32) destHubId!: string;
  @ApiPropertyOptional({ example: 'TRUCK' }) @IsOptional() @IsIn(['VAN', 'TRUCK', 'CAR', 'MOTORCYCLE']) vehicleType?: string;
  @ApiPropertyOptional({ example: 'ن ق ط 1234' }) @IsOptional() @Transform(upper) @IsString() @Matches(PLATE) @MaxLength(20) vehiclePlate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) driverName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) driverPhone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string;
}

export class DispatchManifestDto {
  @ApiPropertyOptional() @IsOptional() @IsIn(['VAN', 'TRUCK', 'CAR', 'MOTORCYCLE']) vehicleType?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(upper) @IsString() @Matches(PLATE) @MaxLength(20) vehiclePlate?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(120) driverName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) driverPhone?: string;
}

export class ScanIntoBagDto {
  @ApiProperty({ description: 'Tracking number of the parcel' }) @Transform(trim) @IsString() @MinLength(4) @MaxLength(40) code!: string;
  @ApiPropertyOptional({ description: 'Bag to put it in (defaults to the newest open bag; one is opened when none is)' }) @IsOptional() @IsString() @MaxLength(32) bagId?: string;
  @ApiPropertyOptional({ description: 'Accept a parcel whose delivery zone is not served by the destination hub' }) @IsOptional() @IsBoolean() force?: boolean;
}

export class SealBagDto {
  @ApiPropertyOptional({ description: 'Number on the plastic seal' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(40) sealNumber?: string;
}

export class ReceiveScanDto {
  @ApiProperty({ description: 'Bag code (BG-…) or a parcel tracking number' }) @Transform(trim) @IsString() @MinLength(4) @MaxLength(40) code!: string;
  @ApiPropertyOptional({ description: 'The parcel arrived damaged' }) @IsOptional() @IsBoolean() damaged?: boolean;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) note?: string;
}

export class UpdateLaneDto {
  @ApiPropertyOptional({ enum: PricingTier }) @IsOptional() @IsIn(Object.keys(PricingTier)) tier?: PricingTier;
  @ApiPropertyOptional({ minimum: 6, maximum: 240 }) @IsOptional() @Type(() => Number) @IsInt() @Min(6) @Max(240) promiseHours?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 23 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(23) cutoffHour?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isActive?: boolean;
}
