import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { assertPermission, requireBrandOwner } from '../users/access';
import { DomainError } from '../../common/errors';
import { IntegrationsService } from './integrations.service';
import { slugToMarketplace } from './marketplaces';
import { CreateIntegrationDto, ImportOrdersDto, IntegrationEventsQueryDto, IntegrationsQueryDto, UpdateIntegrationDto } from './integrations.dto';
import { IntegrationEventsService } from './integration-events.service';
import { StoreSyncService } from './store-sync.service';
import { StoreImportService } from './store-import.service';
import { StoreWebhooksService } from './store-webhooks.service';

type RawRequest = Request & { rawBody?: Buffer };
const VIEW = { staff: 'brands.read', brand: 'integrations.manage' } as const;
const INBOUND_LIMIT = { default: { limit: 240, ttl: 60_000 } };

/**
 * Public inbound store webhooks. Declared first so `/integrations/shopify/…`
 * is never captured by `/integrations/:id`.
 *
 * Responses: 401 bad signature (store retries until fixed), 404 unknown
 * connection, 200 for everything else — including orders we cannot map
 * (the reason is stored on the connection), so stores do not retry forever.
 */
@ApiTags('Integrations')
@Controller({ path: 'integrations', version: '1' })
export class IntegrationsInboundController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Public()
  @Throttle(INBOUND_LIMIT)
  @Post('shopify/:connectionId/orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'Shopify webhook receiver (orders/create, orders/cancelled) — HMAC verified' })
  shopify(@Param('connectionId') connectionId: string, @Req() req: RawRequest) {
    return this.integrations.inboundShopify(connectionId, req.headers, req.rawBody, req.body);
  }

  @Public()
  @Throttle(INBOUND_LIMIT)
  @Post('woocommerce/:connectionId/orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'WooCommerce webhook receiver (order.created / order.updated) — HMAC verified' })
  woocommerce(@Param('connectionId') connectionId: string, @Req() req: RawRequest) {
    return this.integrations.inboundWoo(connectionId, req.headers, req.rawBody, req.body);
  }

  @Public()
  @Throttle(INBOUND_LIMIT)
  @Post(':provider/:connectionId/orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'EasyOrders / Zid / Salla / YouCan order webhooks (provider = easyorders | zid | salla | youcan) — signature or shared secret verified' })
  marketplace(@Param('provider') slug: string, @Param('connectionId') connectionId: string, @Req() req: RawRequest, @Query('token') token?: string) {
    const provider = slugToMarketplace(slug);
    if (!provider) throw new DomainError('NOT_FOUND', `Unknown store platform ${slug}`, HttpStatus.NOT_FOUND);
    return this.integrations.inboundMarketplace(provider, connectionId, { headers: req.headers, rawBody: req.rawBody, body: req.body, token: token ?? null });
  }
}

/**
 * Event log, replay, on-demand import and webhook setup. Declared before
 * IntegrationsController so `/integrations/meta` and `/integrations/events`
 * are never captured by `/integrations/:id`.
 */
@ApiTags('Integrations')
@ApiBearerAuth()
@Controller({ path: 'integrations', version: '1' })
export class IntegrationsToolsController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly events: IntegrationEventsService,
    private readonly sync: StoreSyncService,
    private readonly importer: StoreImportService,
    private readonly webhooks: StoreWebhooksService,
  ) {}

  @Access({ actors: ['staff', 'brand'] })
  @Get('meta')
  @ApiOperation({ summary: 'What each store platform supports: status sync actions and defaults, order import, automatic webhook setup' })
  meta(@CurrentPrincipal() p: Principal) {
    assertPermission(p, VIEW);
    return this.integrations.meta();
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get('events')
  @ApiOperation({ summary: 'Event log: what arrived from the stores and what was sent back (brand: own connections; staff: all)' })
  listEvents(@CurrentPrincipal() p: Principal, @Query() q: IntegrationEventsQueryDto) {
    assertPermission(p, VIEW);
    return this.events.list(p, q);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get('events/:eventId')
  @ApiOperation({ summary: 'One event with its stored (redacted) payload' })
  getEvent(@CurrentPrincipal() p: Principal, @Param('eventId') eventId: string) {
    assertPermission(p, VIEW);
    return this.events.get(p, eventId);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['integrations.manage'] })
  @Post('events/:eventId/replay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Process a stored store event again (inbound) or send a status update again (outbound). Idempotent.' })
  async replay(@CurrentPrincipal() p: Principal, @Param('eventId') eventId: string, @RequestMeta() meta: RequestMetaInfo) {
    const e = await this.events.load(p, eventId);
    return e.direction === 'OUTBOUND' ? this.sync.retry(e) : this.integrations.replayInbound(p, e, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['integrations.manage'] })
  @Post(':id/import')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pull the store orders of the last N days now (Shopify, WooCommerce). Idempotent with webhook-created orders; import rules apply.' })
  async importNow(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: ImportOrdersDto) {
    return this.importer.importRecent(await this.integrations.load(p, id), dto.days ?? 3);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get(':id/webhooks')
  @ApiOperation({ summary: 'Webhooks registered in the store for this connection (asks the store when it can)' })
  async webhookStatus(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    assertPermission(p, VIEW);
    return this.webhooks.status(await this.integrations.load(p, id));
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['integrations.manage'] })
  @Post(':id/webhooks/register')
  @HttpCode(200)
  @ApiOperation({ summary: 'Register (or repair) the order webhooks in the store through its API (Shopify, WooCommerce)' })
  async registerWebhooks(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.webhooks.register(await this.integrations.load(p, id));
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['integrations.manage'] })
  @Delete(':id/webhooks')
  @ApiOperation({ summary: 'Remove the webhooks GoTurtle registered in the store' })
  async removeWebhooks(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.webhooks.unregister(await this.integrations.load(p, id));
  }
}

@ApiTags('Integrations')
@ApiBearerAuth()
@Controller({ path: 'integrations', version: '1' })
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Access({ actors: ['staff', 'brand'] })
  @Get()
  @ApiOperation({ summary: 'Store connections (brand: own; staff: all, filter brandId/provider/status)' })
  list(@CurrentPrincipal() p: Principal, @Query() q: IntegrationsQueryDto) {
    assertPermission(p, VIEW);
    return this.integrations.list(p, q);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Post()
  @ApiOperation({ summary: 'Brand owner: connect a Shopify / WooCommerce / EasyOrders / Zid / Salla / YouCan store (returns webhookUrl + inboundSecret)' })
  create(@CurrentPrincipal() p: Principal, @Body() dto: CreateIntegrationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.integrations.create(requireBrandOwner(p).brandId, dto, p, meta);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get(':id')
  get(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    assertPermission(p, VIEW);
    return this.integrations.get(p, id);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Patch(':id')
  update(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: UpdateIntegrationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.integrations.update(p, id, dto, meta);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Delete(':id')
  remove(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.integrations.remove(p, id, meta);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Post(':id/rotate-secret')
  @HttpCode(200)
  rotate(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    requireBrandOwner(p);
    return this.integrations.rotateInboundSecret(p, id, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['integrations.manage'] })
  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Check the stored credentials against the store API' })
  test(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.integrations.test(p, id);
  }
}
