import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class ListGatewayTxQuery extends PageQuery {
  @ApiPropertyOptional({ enum: ['PENDING', 'MATCHED', 'MISMATCH', 'RESOLVED'] }) @IsOptional() @IsIn(['PENDING', 'MATCHED', 'MISMATCH', 'RESOLVED']) reconStatus?: 'PENDING' | 'MATCHED' | 'MISMATCH' | 'RESOLVED';
  @ApiPropertyOptional({ enum: ['PAYMENT', 'REFUND', 'VOID'] }) @IsOptional() @IsIn(['PAYMENT', 'REFUND', 'VOID']) kind?: 'PAYMENT' | 'REFUND' | 'VOID';
}

export class RefundDto {
  @ApiProperty({ example: 'Order cancelled after online payment' }) @IsString() @MinLength(3) @MaxLength(300) reason!: string;
  @ApiPropertyOptional({ description: 'Piasters (default: everything not refunded yet)' }) @IsOptional() @IsInt() @Min(1) @Max(1_000_000_000) amountCents?: number;
}

export class ResolveDto {
  @ApiProperty() @IsString() @MinLength(3) @MaxLength(300) note!: string;
}
