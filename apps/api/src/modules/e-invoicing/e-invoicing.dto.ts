import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { EtaDocumentStatus, EtaDocumentType, EtaReceiverType } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';

export class ListEtaDocumentsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: Object.values(EtaDocumentStatus) }) @IsOptional() @IsIn(Object.values(EtaDocumentStatus)) status?: EtaDocumentStatus;
  @ApiPropertyOptional({ enum: Object.values(EtaDocumentType) }) @IsOptional() @IsIn(Object.values(EtaDocumentType)) documentType?: EtaDocumentType;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) brandId?: string;
  @ApiPropertyOptional({ description: 'Only documents of this settlement' }) @IsOptional() @IsString() @MaxLength(32) settlementId?: string;
}

export class TaxProfileDto {
  @ApiProperty({ enum: Object.values(EtaReceiverType), description: 'B = company, P = person, F = foreigner' }) @IsIn(Object.values(EtaReceiverType)) receiverType!: EtaReceiverType;
  @ApiPropertyOptional({ example: '123456789' }) @IsOptional() @Matches(/^\d{9}$/) taxRegistrationNumber?: string | null;
  @ApiPropertyOptional({ example: '29001011234567' }) @IsOptional() @Matches(/^\d{14}$/) nationalId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) legalName?: string | null;
  @ApiPropertyOptional({ example: 'Cairo' }) @IsOptional() @IsString() @MaxLength(100) governate?: string | null;
  @ApiPropertyOptional({ example: 'Nasr City' }) @IsOptional() @IsString() @MaxLength(100) regionCity?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) street?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(50) buildingNumber?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) postalCode?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsEmail() @MaxLength(191) email?: string | null;
}

export class CreditNoteDto {
  @ApiProperty({ example: 'Fees waived for 3 damaged parcels' }) @IsString() @MinLength(3) @MaxLength(300) reason!: string;
  @ApiPropertyOptional({ description: 'Amount before VAT in piasters (default: everything not yet credited)' }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) netCents?: number;
}

export class EtaReasonDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}
