import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { Allow, IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { PageQuery } from '../../../common/pagination';
import { IntegrationSettingsDto } from '../integrations.dto';

export class CustomAuthDto {
  @ApiPropertyOptional({ default: true, description: 'Accept the secret as ?token= in the webhook URL (for tools that can only call a plain URL)' })
  @IsOptional() @IsBoolean() allowUrlToken?: boolean;

  @ApiPropertyOptional({ nullable: true, example: 'X-Webhook-Signature', description: 'Extra header your system puts its HMAC-SHA256 signature in (X-GoTurtle-Signature, X-Signature and X-Hub-Signature-256 always work)' })
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @Matches(/^[A-Za-z0-9-]{1,60}$/, { message: 'signatureHeader must be a header name (letters, digits and dashes)' }) signatureHeader?: string | null;
}

export class CreateCustomIntegrationDto {
  @ApiProperty({ example: 'My website', description: 'A name you will recognise — your site, form or automation' })
  @IsString() @MinLength(2) @MaxLength(80) name!: string;

  @ApiPropertyOptional({ type: IntegrationSettingsDto })
  @IsOptional() @ValidateNested() @Type(() => IntegrationSettingsDto) settings?: IntegrationSettingsDto;

  @ApiPropertyOptional({ description: 'Optional: the signing secret your system already uses (stored encrypted). Otherwise use the generated inboundSecret.' })
  @IsOptional() @IsString() @MaxLength(300) signingSecret?: string;

  @ApiPropertyOptional({ description: 'Start from a preset (see GET /integrations/custom/presets)' })
  @IsOptional() @IsString() @MaxLength(60) presetId?: string;
}

export class UpdateCustomIntegrationDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'PAUSED'] })
  @IsOptional() @IsIn(['ACTIVE', 'PAUSED']) status?: 'ACTIVE' | 'PAUSED';

  @ApiPropertyOptional({ type: IntegrationSettingsDto })
  @IsOptional() @ValidateNested() @Type(() => IntegrationSettingsDto) settings?: IntegrationSettingsDto;

  @ApiPropertyOptional({ type: CustomAuthDto })
  @IsOptional() @ValidateNested() @Type(() => CustomAuthDto) auth?: CustomAuthDto;

  @ApiPropertyOptional({ description: 'Your own signing secret (stored encrypted, never returned); send "" to remove it' })
  @IsOptional() @IsString() @MaxLength(300) signingSecret?: string;
}

export class SetMappingDto {
  @ApiProperty({ description: 'The field mapping (validated server-side; see the CustomMapping shape in the docs)' })
  @Allow() mapping!: unknown;
}

export class SuggestDto {
  @ApiPropertyOptional({ description: 'A sample order payload (any JSON). Defaults to the last payload this connection received.' })
  @Allow() sample?: unknown;
}

export class PreviewDto {
  @ApiPropertyOptional({ description: 'A sample order payload (any JSON). Defaults to the last payload this connection received.' })
  @Allow() sample?: unknown;

  @ApiPropertyOptional({ description: 'The mapping being edited. Defaults to the saved mapping.' })
  @Allow() mapping?: unknown;
}

export class CustomIntegrationsQueryDto extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' })
  @IsOptional() @IsString() @MaxLength(32) brandId?: string;
}
