import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsLatitude, IsLongitude, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { INCIDENT_TYPES, type IncidentType } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';

/** Only files uploaded through POST /files are accepted as evidence. */
const UPLOADED_FILE = /^\/api\/v1\/files\/[A-Za-z0-9_./-]+$/;

export class CreateIncidentDto {
  @ApiProperty({ enum: INCIDENT_TYPES }) @IsIn(INCIDENT_TYPES as unknown as string[]) type!: IncidentType;
  @ApiPropertyOptional({ description: 'An order assigned to me (the stop the problem is about)' }) @IsOptional() @IsString() @MaxLength(32) orderId?: string;
  @ApiPropertyOptional({ description: 'What happened (required for OTHER)' }) @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional({ description: 'Uploaded photo URL (/api/v1/files/…)' })
  @IsOptional() @IsString() @MaxLength(500) @Matches(UPLOADED_FILE, { message: 'photoUrl must be an uploaded file URL' }) photoUrl?: string;
  @ApiPropertyOptional({ example: 30.0566 }) @IsOptional() @IsLatitude() lat?: number;
  @ApiPropertyOptional({ example: 31.3372 }) @IsOptional() @IsLongitude() lng?: number;
  @ApiPropertyOptional({ description: 'GPS accuracy in metres' }) @IsOptional() @IsNumber() @Min(0) @Max(100_000) accuracyM?: number;
  @ApiPropertyOptional({ description: 'Client-generated id (8–40 chars) — resending the same report returns the first one' })
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,40}$/, { message: 'clientRef must be 8–40 letters, digits, - or _' }) clientRef?: string;
}

export class IncidentLocationDto {
  @ApiProperty({ example: 30.0566 }) @IsLatitude() lat!: number;
  @ApiProperty({ example: 31.3372 }) @IsLongitude() lng!: number;
  @ApiPropertyOptional({ description: 'Metres' }) @IsOptional() @IsNumber() @Min(0) @Max(100_000) accuracyM?: number;
  @ApiPropertyOptional({ description: 'Battery 0–100 %' }) @IsOptional() @IsInt() @Min(0) @Max(100) battery?: number;
}

export class ResolveIncidentDto {
  @ApiProperty({ description: 'What was done (shown to the hero)' }) @IsString() @MinLength(2) @MaxLength(1000) note!: string;
}

export const INCIDENT_FILTERS = ['active', 'open', 'acknowledged', 'resolved'] as const;
export type IncidentFilter = (typeof INCIDENT_FILTERS)[number];

export class IncidentsQueryDto extends PageQuery {
  @ApiPropertyOptional({ enum: INCIDENT_FILTERS, description: 'active = open + acknowledged; resolved = resolved + cancelled by the hero' })
  @IsOptional() @IsIn(INCIDENT_FILTERS as unknown as string[]) status?: IncidentFilter;
  @ApiPropertyOptional({ enum: INCIDENT_TYPES }) @IsOptional() @IsIn(INCIDENT_TYPES as unknown as string[]) type?: IncidentType;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) hubId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) courierId?: string;
}
