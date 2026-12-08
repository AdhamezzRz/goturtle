import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsISO8601, IsLatitude, IsLongitude, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CLIENT_ACTION_ID_PATTERN, CollectionMethod, FailureReason } from '@goturtle/shared';

export class PositionDto {
  @ApiPropertyOptional() @IsOptional() @IsLatitude() lat?: number;
  @ApiPropertyOptional() @IsOptional() @IsLongitude() lng?: number;
}

/** Fields the hero app's offline outbox adds to every action it may replay. */
export class OfflineActionDto extends PositionDto {
  @ApiPropertyOptional({ description: 'Idempotency key (8–64 chars [A-Za-z0-9_-]). A replay with the same key returns the current stop without applying the action again.', example: '6f1c2a90-7d3e-4b1f-9a0e-1234567890ab' })
  @IsOptional() @IsString() @Matches(CLIENT_ACTION_ID_PATTERN, { message: 'clientActionId must be 8–64 characters of A-Z, a-z, 0-9, _ or -' }) clientActionId?: string;
  @ApiPropertyOptional({ description: 'When the hero really did it (taken offline): ISO date-time within the last 24 h, at most 2 min ahead. Defaults to when the request is received.' })
  @IsOptional() @IsISO8601({ strict: true }) occurredAt?: string;
}

export class DeliverDto extends OfflineActionDto {
  @ApiProperty({ description: 'Cash collected in piasters — must equal the order collectCents' }) @IsInt() @Min(0) @Max(20_000_000) collectedCents!: number;
  @ApiPropertyOptional({ description: 'Recipient delivery code (required when the order needs OTP)' }) @IsOptional() @IsString() @MinLength(4) @MaxLength(8) otp?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) podPhotoUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) signatureUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(150) receivedBy?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional({ enum: CollectionMethod, default: 'CASH', description: 'How the recipient paid. Non-cash never enters the hero custody; finance confirms it.' })
  @IsOptional() @IsIn(Object.values(CollectionMethod)) collectionMethod?: CollectionMethod;
  @ApiPropertyOptional({ description: 'Transfer / card slip reference (required for INSTAPAY, WALLET and CARD)' })
  @IsOptional() @IsString() @MaxLength(120) collectionReference?: string;
}

export class FailDto extends OfflineActionDto {
  @ApiProperty({ enum: FailureReason }) @IsIn(Object.values(FailureReason)) reason!: FailureReason;
  @ApiPropertyOptional({ description: 'Required when reason is OTHER' }) @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) photoUrl?: string;
  @ApiPropertyOptional({ description: 'Customer asked for another day (today … +7)' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) rescheduleDate?: string;
}

export class NoteDto extends OfflineActionDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class ReturnedDto extends OfflineActionDto {
  @ApiPropertyOptional({ description: 'Brand representative who received the return' }) @IsOptional() @IsString() @MaxLength(150) receivedBy?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) photoUrl?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1000) note?: string;
}
