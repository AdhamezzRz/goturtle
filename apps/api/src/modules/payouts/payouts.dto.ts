import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CashoutStatus, HeroAdvanceStatus, HeroPayoutMethodType } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';

const METHOD_TYPES = Object.values(HeroPayoutMethodType);

export class PayoutMethodDto {
  @ApiProperty({ enum: METHOD_TYPES }) @IsIn(METHOD_TYPES) type!: HeroPayoutMethodType;
  @ApiPropertyOptional({ example: 'My Vodafone Cash' }) @IsOptional() @IsString() @MaxLength(80) label?: string;
  @ApiPropertyOptional({ description: 'Wallet number (VODAFONE_CASH / WALLET)', example: '01012345678' }) @IsOptional() @IsString() @MaxLength(25) walletPhone?: string;
  @ApiPropertyOptional({ description: 'InstaPay address (INSTAPAY)', example: 'ahmed@instapay' }) @IsOptional() @IsString() @MaxLength(120) instapayAddress?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) bankName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) accountName?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(40) accountNumber?: string;
  @ApiPropertyOptional({ example: 'EG380019000500000000263180002' }) @IsOptional() @IsString() @MaxLength(45) iban?: string;
  @ApiPropertyOptional({ default: false }) @IsOptional() @IsBoolean() isDefault?: boolean;
}

export class RequestCashoutDto {
  @ApiProperty({ description: 'Amount to take out of the balance, piasters', example: 25000 }) @IsInt() @Min(1) @Max(1_000_000_000) amountCents!: number;
  @ApiPropertyOptional({ description: 'Saved payout method (defaults to the hero default)' }) @IsOptional() @IsString() @MaxLength(32) methodId?: string;
  @ApiPropertyOptional({ description: 'Client-generated key; repeating the request with the same key returns the first cash-out' })
  @IsOptional() @IsString() @MinLength(8) @MaxLength(80) @Matches(/^[A-Za-z0-9._:-]+$/)
  idempotencyKey?: string;
}

export class ListCashoutsQuery extends PageQuery {
  @ApiPropertyOptional({ enum: Object.values(CashoutStatus) }) @IsOptional() @IsIn(Object.values(CashoutStatus)) status?: CashoutStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) courierId?: string;
  @ApiPropertyOptional({ enum: METHOD_TYPES }) @IsOptional() @IsIn(METHOD_TYPES) methodType?: HeroPayoutMethodType;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) batchId?: string;
}

export class ReasonDto {
  @ApiProperty({ example: 'Wallet number is not registered' }) @IsString() @MinLength(3) @MaxLength(500) reason!: string;
}

export class PayCashoutDto {
  @ApiPropertyOptional({ description: 'Bank / wallet transfer reference' }) @IsOptional() @IsString() @MaxLength(120) paymentReference?: string;
}

export class ExportCashoutsDto {
  @ApiPropertyOptional({ type: [String], description: 'Approved cash-outs to export (default: every approved one)' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsString({ each: true })
  ids?: string[];
  @ApiPropertyOptional({ enum: METHOD_TYPES, description: 'Only this payout method (one file per portal)' }) @IsOptional() @IsIn(METHOD_TYPES) methodType?: HeroPayoutMethodType;
}

// ------------------------------------------------------------------ advances

export class RequestHeroAdvanceDto {
  @ApiProperty({ example: 100000 }) @IsInt() @Min(1) @Max(100_000_000) amountCents!: number;
  @ApiPropertyOptional({ example: 'School fees' }) @IsOptional() @IsString() @MaxLength(500) reason?: string;
  @ApiPropertyOptional({ description: 'Saved payout method (defaults to the hero default)' }) @IsOptional() @IsString() @MaxLength(32) methodId?: string;
}

export class ListHeroAdvancesQuery extends PageQuery {
  @ApiPropertyOptional({ enum: Object.values(HeroAdvanceStatus) }) @IsOptional() @IsIn(Object.values(HeroAdvanceStatus)) status?: HeroAdvanceStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) courierId?: string;
}

export class ApproveHeroAdvanceDto {
  @ApiPropertyOptional({ description: 'Pay in cash from the hub treasury instead of the hero payout method', default: false }) @IsOptional() @IsBoolean() cash?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) paymentReference?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class RepayHeroAdvanceDto {
  @ApiProperty({ example: 20000 }) @Type(() => Number) @IsInt() @Min(1) @Max(100_000_000) amountCents!: number;
  @ApiProperty({ enum: ['BALANCE', 'CASH'], description: 'BALANCE = deduct from the hero earnings balance; CASH = the hero paid cash at the hub' })
  @IsIn(['BALANCE', 'CASH'])
  source!: 'BALANCE' | 'CASH';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
}
