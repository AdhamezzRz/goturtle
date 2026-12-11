import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsISO8601, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import { ServiceLevel } from '@goturtle/shared';
import { PageQuery } from '../../common/pagination';

export const CONNECTOR_PROVIDERS = ['SHOPIFY', 'WOOCOMMERCE', 'EASYORDERS', 'ZID', 'SALLA', 'YOUCAN'] as const;
export type ConnectorProvider = (typeof CONNECTOR_PROVIDERS)[number];

export class IntegrationCredentialsDto {
  @ApiPropertyOptional({ description: 'Shopify Admin API token (shpat_…), Salla / YouCan OAuth access token, Zid X-Manager-Token or EasyOrders API key — used by the credentials test' })
  @IsOptional() @IsString() @MaxLength(1000) accessToken?: string;

  @ApiPropertyOptional({ description: 'Shopify: webhook signing secret / app client secret. WooCommerce: the secret typed in the webhook settings (otherwise use the connection inboundSecret)' })
  @IsOptional() @IsString() @MaxLength(300) webhookSecret?: string;

  @ApiPropertyOptional({ description: 'WooCommerce REST consumer key (ck_…)' })
  @IsOptional() @IsString() @MaxLength(300) consumerKey?: string;

  @ApiPropertyOptional({ description: 'WooCommerce REST consumer secret (cs_…)' })
  @IsOptional() @IsString() @MaxLength(300) consumerSecret?: string;

  @ApiPropertyOptional({ description: 'Zid: Authorization bearer token (the X-Manager-Token goes in accessToken)' })
  @IsOptional() @IsString() @MaxLength(1000) authorizationToken?: string;

  @ApiPropertyOptional({ description: 'Shopify app created in the Dev Dashboard: client ID (exchanged with the secret for a 24 h Admin API token)' })
  @IsOptional() @IsString() @MaxLength(300) clientId?: string;

  @ApiPropertyOptional({ description: 'Shopify app client secret (also the key Shopify signs API-registered webhooks with)' })
  @IsOptional() @IsString() @MaxLength(300) clientSecret?: string;
}

export class ImportRulesDto {
  @ApiPropertyOptional({ enum: ['ANY', 'COD_ONLY', 'PREPAID_ONLY'], default: 'ANY' })
  @IsOptional() @IsIn(['ANY', 'COD_ONLY', 'PREPAID_ONLY']) payment?: 'ANY' | 'COD_ONLY' | 'PREPAID_ONLY';

  @ApiPropertyOptional({ default: false, description: 'Skip orders paid online whose payment has not gone through yet (Shopify, WooCommerce)' })
  @IsOptional() @IsBoolean() skipUnpaid?: boolean;

  @ApiPropertyOptional({ type: [String], example: ['processing'], description: 'Only import orders in these store statuses (the store’s own names). Empty = no status filter' })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) statuses?: string[];
}

export class SyncBackDto {
  @ApiPropertyOptional({ description: 'Send shipment progress back to the store' })
  @IsOptional() @IsBoolean() enabled?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Let the store notify the shopper (Shopify notify_customer, WooCommerce customer note, Salla status SMS)' })
  @IsOptional() @IsBoolean() notifyCustomer?: boolean;

  @ApiPropertyOptional({
    example: { PICKED_UP: 'in_transit', DELIVERED: 'delivered' },
    description: 'GoTurtle milestone (PICKED_UP, OUT_FOR_DELIVERY, DELIVERED, FAILED_ATTEMPT, RETURNED, CANCELLED) → store-side action from GET /integrations/meta; "" = do nothing',
  })
  @IsOptional() @IsObject() map?: Record<string, string>;
}

export class IntegrationSettingsDto {
  @ApiPropertyOptional({ default: true, description: 'Create GoTurtle orders automatically from incoming store orders' })
  @IsOptional() @IsBoolean() autoCreate?: boolean;

  @ApiPropertyOptional({ enum: Object.values(ServiceLevel), default: 'STANDARD' })
  @IsOptional() @IsIn(Object.values(ServiceLevel)) defaultServiceLevel?: ServiceLevel;

  @ApiPropertyOptional({ type: [String], example: ['Cash on Delivery (COD)', 'cod'], description: 'Payment gateway names treated as cash on delivery' })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(100, { each: true }) codGateways?: string[];

  @ApiPropertyOptional({ default: 1000 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) defaultWeightGrams?: number;

  @ApiPropertyOptional({ nullable: true, description: 'Pickup location for imported orders (defaults to the brand default)' })
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(32) pickupLocationId?: string | null;

  @ApiPropertyOptional({ type: ImportRulesDto, description: 'Which store orders become shipments' })
  @IsOptional() @ValidateNested() @Type(() => ImportRulesDto) importRules?: ImportRulesDto;

  @ApiPropertyOptional({ type: SyncBackDto, description: 'What the store is told as the shipment moves' })
  @IsOptional() @ValidateNested() @Type(() => SyncBackDto) syncBack?: SyncBackDto;

  @ApiPropertyOptional({ description: 'Pull recent store orders periodically to catch missed webhooks (Shopify, WooCommerce)' })
  @IsOptional() @IsBoolean() reconcile?: boolean;
}

export class CreateIntegrationDto {
  @ApiProperty({ enum: CONNECTOR_PROVIDERS })
  @IsIn(CONNECTOR_PROVIDERS as unknown as string[])
  provider!: ConnectorProvider;

  @ApiProperty({ example: 'nile-threads.myshopify.com', description: 'Shopify: *.myshopify.com. WooCommerce: the store host (and path), e.g. shop.example.com. EasyOrders / Zid / Salla / YouCan: store domain, handle or merchant id' })
  @IsString() @MinLength(3) @MaxLength(191) shopDomain!: string;

  @ApiPropertyOptional({ type: IntegrationCredentialsDto })
  @IsOptional() @ValidateNested() @Type(() => IntegrationCredentialsDto) credentials?: IntegrationCredentialsDto;

  @ApiPropertyOptional({ type: IntegrationSettingsDto })
  @IsOptional() @ValidateNested() @Type(() => IntegrationSettingsDto) settings?: IntegrationSettingsDto;
}

export class UpdateIntegrationDto {
  @ApiPropertyOptional()
  @IsOptional() @IsString() @MinLength(3) @MaxLength(191) shopDomain?: string;

  @ApiPropertyOptional({ type: IntegrationCredentialsDto, description: 'Merged into the stored (encrypted) credentials; send "" to clear a field' })
  @IsOptional() @ValidateNested() @Type(() => IntegrationCredentialsDto) credentials?: IntegrationCredentialsDto;

  @ApiPropertyOptional({ type: IntegrationSettingsDto })
  @IsOptional() @ValidateNested() @Type(() => IntegrationSettingsDto) settings?: IntegrationSettingsDto;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'PAUSED'] })
  @IsOptional() @IsIn(['ACTIVE', 'PAUSED']) status?: 'ACTIVE' | 'PAUSED';
}

export class IntegrationsQueryDto extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' })
  @IsOptional() @IsString() @MaxLength(32) brandId?: string;

  @ApiPropertyOptional({ enum: CONNECTOR_PROVIDERS })
  @IsOptional() @IsIn(CONNECTOR_PROVIDERS as unknown as string[]) provider?: ConnectorProvider;

  @ApiPropertyOptional({ enum: ['ACTIVE', 'PAUSED', 'ERROR'] })
  @IsOptional() @IsIn(['ACTIVE', 'PAUSED', 'ERROR']) status?: 'ACTIVE' | 'PAUSED' | 'ERROR';
}

export const EVENT_OUTCOMES = ['PENDING', 'CREATED', 'DUPLICATE', 'CANCELLED', 'SKIPPED', 'REJECTED', 'FAILED', 'SYNCED'] as const;

export class IntegrationEventsQueryDto extends PageQuery {
  @ApiPropertyOptional({ description: 'Staff only' })
  @IsOptional() @IsString() @MaxLength(32) brandId?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(32) connectionId?: string;

  @ApiPropertyOptional({ enum: CONNECTOR_PROVIDERS })
  @IsOptional() @IsIn(CONNECTOR_PROVIDERS as unknown as string[]) provider?: ConnectorProvider;

  @ApiPropertyOptional({ enum: ['INBOUND', 'OUTBOUND'] })
  @IsOptional() @IsIn(['INBOUND', 'OUTBOUND']) direction?: 'INBOUND' | 'OUTBOUND';

  @ApiPropertyOptional({ description: `One or more of ${EVENT_OUTCOMES.join(', ')} (comma-separated)` })
  @IsOptional() @Matches(/^[A-Z]+(,[A-Z]+)*$/) @MaxLength(100) outcome?: string;

  @ApiPropertyOptional({ description: 'Only rejected / failed events nobody has dealt with yet' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true' || value === '1') @IsBoolean() attention?: boolean;

  @ApiPropertyOptional({ description: 'Store order number, store order id, tracking number or text in the reason' })
  @IsOptional() @IsString() @MaxLength(100) q?: string;

  @ApiPropertyOptional({ description: 'ISO date-time' })
  @IsOptional() @IsISO8601() from?: string;

  @ApiPropertyOptional({ description: 'ISO date-time' })
  @IsOptional() @IsISO8601() to?: string;
}

export class ImportOrdersDto {
  @ApiPropertyOptional({ default: 3, minimum: 1, maximum: 30, description: 'Pull store orders created in the last N days' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(30) days?: number;
}
