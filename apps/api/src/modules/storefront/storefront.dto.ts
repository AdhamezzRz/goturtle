import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { PaymentMethod, ServiceLevel } from '@goturtle/shared';

const toBool = ({ value }: { value: unknown }) => (value === true || value === 'true' || value === '1' ? true : value === false || value === 'false' || value === '0' ? false : value);

export const PUBLISHABLE_RATE_MIN = 10;
export const PUBLISHABLE_RATE_MAX = 600;
export const MAX_ALLOWED_ORIGINS = 10;

// ------------------------------------------------------------------ publishable keys

export class CreatePublishableKeyDto {
  @ApiProperty({ example: 'Main website' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({
    example: ['https://shop.example.com', 'https://*.example.com'],
    description: 'Browser origins allowed to use the key (scheme + host, no path). `https://*.example.com` covers sub-domains.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ALLOWED_ORIGINS)
  @IsString({ each: true })
  @MaxLength(191, { each: true })
  allowedOrigins!: string[];

  @ApiPropertyOptional({ default: 60, minimum: PUBLISHABLE_RATE_MIN, maximum: PUBLISHABLE_RATE_MAX, description: 'Requests per minute for this key (all visitors together)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PUBLISHABLE_RATE_MIN)
  @Max(PUBLISHABLE_RATE_MAX)
  rateLimitPerMinute?: number;
}

export class UpdatePublishableKeyDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_ALLOWED_ORIGINS)
  @IsString({ each: true })
  @MaxLength(191, { each: true })
  allowedOrigins?: string[];

  @ApiPropertyOptional({ minimum: PUBLISHABLE_RATE_MIN, maximum: PUBLISHABLE_RATE_MAX })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(PUBLISHABLE_RATE_MIN)
  @Max(PUBLISHABLE_RATE_MAX)
  rateLimitPerMinute?: number;
}

export class PublishableKeysQueryDto {
  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  includeRevoked?: boolean;

  @ApiPropertyOptional({ description: 'Staff only: filter by brand' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  brandId?: string;
}

// ------------------------------------------------------------------ widgets (public, query strings)

export class WidgetQuoteQueryDto {
  @ApiPropertyOptional({ description: 'Publishable key (gt_pk_…). May also be sent as the X-Publishable-Key header.' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  pk?: string;

  @ApiProperty({ description: 'Area id from GET /widgets/areas' })
  @IsString()
  @MaxLength(32)
  zoneId!: string;

  @ApiPropertyOptional({ enum: ServiceLevel, default: 'STANDARD' })
  @IsOptional()
  @IsIn(Object.values(ServiceLevel))
  serviceLevel?: ServiceLevel;

  @ApiPropertyOptional({ default: 1000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000)
  weightGrams?: number;

  @ApiPropertyOptional({ enum: PaymentMethod, default: 'COD' })
  @IsOptional()
  @IsIn(Object.values(PaymentMethod))
  paymentMethod?: PaymentMethod;

  @ApiPropertyOptional({ default: 0, description: 'Order value collected on delivery, in piasters (adds the cash-on-delivery fee)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  codAmountCents?: number;
}

// ------------------------------------------------------------------ plugin connection (API key)

export const PLUGIN_PLATFORMS = ['WOOCOMMERCE'] as const;
export type PluginPlatform = (typeof PLUGIN_PLATFORMS)[number];

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;

export class PluginConnectDto {
  @ApiProperty({ enum: PLUGIN_PLATFORMS, example: 'WOOCOMMERCE' })
  @IsIn([...PLUGIN_PLATFORMS])
  platform!: PluginPlatform;

  @ApiProperty({ example: 'https://shop.example.com' })
  @IsString()
  @MaxLength(191)
  siteUrl!: string;

  @ApiPropertyOptional({ example: 'https://shop.example.com/wp-json/goturtle/v1/webhook', description: 'Where GoTurtle sends signed order events. Omit to connect without status updates.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  webhookUrl?: string;

  @ApiPropertyOptional({ example: '1.0.0' }) @IsOptional() @Matches(VERSION) pluginVersion?: string;
  @ApiPropertyOptional({ example: '9.4.2', description: 'Store platform version (WooCommerce)' }) @IsOptional() @Matches(VERSION) platformVersion?: string;
  @ApiPropertyOptional({ example: '6.7.1', description: 'CMS version (WordPress)' }) @IsOptional() @Matches(VERSION) cmsVersion?: string;
  @ApiPropertyOptional({ example: '8.3.6' }) @IsOptional() @Matches(VERSION) phpVersion?: string;
  @ApiPropertyOptional({ example: 'ar' }) @IsOptional() @IsString() @MaxLength(20) locale?: string;
}

export class PluginSiteQueryDto {
  @ApiProperty({ enum: PLUGIN_PLATFORMS })
  @IsIn([...PLUGIN_PLATFORMS])
  platform!: PluginPlatform;

  @ApiProperty({ example: 'https://shop.example.com' })
  @IsString()
  @MaxLength(191)
  siteUrl!: string;
}
