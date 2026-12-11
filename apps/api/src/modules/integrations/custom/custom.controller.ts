import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../../common/decorators';
import type { Principal } from '../../../common/principal';
import { assertPermission, requireBrandOwner } from '../../users/access';
import { CustomIntegrationsService } from './custom.service';
import { CreateCustomIntegrationDto, CustomIntegrationsQueryDto, PreviewDto, SetMappingDto, SuggestDto, UpdateCustomIntegrationDto } from './custom.dto';

type RawRequest = Request & { rawBody?: Buffer };
const VIEW = { staff: 'brands.read', brand: 'integrations.manage' } as const;
const INBOUND_LIMIT = { default: { limit: 240, ttl: 60_000 } };
const EDITOR_LIMIT = { default: { limit: 120, ttl: 60_000 } };

/**
 * Public webhook of the universal connector. Must be registered before
 * IntegrationsInboundController, whose `:provider/:connectionId/orders` would
 * otherwise capture `custom/:connectionId/orders`.
 *
 * Authentication (any one): HMAC-SHA256 of the raw body in `X-GoTurtle-Signature`
 * (hex or base64, optional `sha256=`), the secret in `Authorization: Bearer` /
 * `X-GoTurtle-Token`, or `?token=` in the URL.
 * Responses: 401 bad credentials, 404 unknown connection, 413 body too large,
 * 200 for everything else — the body says what happened.
 */
@ApiTags('Integrations')
@Controller({ path: 'integrations/custom', version: '1' })
export class CustomIntegrationsInboundController {
  constructor(private readonly custom: CustomIntegrationsService) {}

  @Public()
  @Throttle(INBOUND_LIMIT)
  @Post(':connectionId/orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'Universal connector webhook: POST your order JSON (one order or a list) in your own shape — mapped by the connection\'s field mapping' })
  orders(@Param('connectionId') connectionId: string, @Req() req: RawRequest, @Query('token') token?: string) {
    return this.custom.inbound(connectionId, { headers: req.headers, rawBody: req.rawBody, body: req.body, token: typeof token === 'string' ? token : null });
  }
}

/** Brand (and read-only staff) API behind the mapping editor. Registered before IntegrationsController (`/integrations/:id`). */
@ApiTags('Integrations')
@ApiBearerAuth()
@Controller({ path: 'integrations/custom', version: '1' })
export class CustomIntegrationsController {
  constructor(private readonly custom: CustomIntegrationsService) {}

  @Access({ actors: ['staff', 'brand'] })
  @Get()
  @ApiOperation({ summary: 'Custom connections (brand: own; staff: all, filter brandId)' })
  list(@CurrentPrincipal() p: Principal, @Query() q: CustomIntegrationsQueryDto) {
    assertPermission(p, VIEW);
    return this.custom.list(p, q);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get('presets')
  @ApiOperation({ summary: 'Ready-made mappings: generic templates and platform order shapes checked against official docs' })
  presets(@CurrentPrincipal() p: Principal) {
    assertPermission(p, VIEW);
    return this.custom.presets();
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Post()
  @ApiOperation({ summary: 'Brand owner: create a custom connection (returns webhookUrl + inboundSecret)' })
  create(@CurrentPrincipal() p: Principal, @Body() dto: CreateCustomIntegrationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.custom.create(requireBrandOwner(p).brandId, dto, p, meta);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get(':id')
  get(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    assertPermission(p, VIEW);
    return this.custom.get(p, id);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Patch(':id')
  @ApiOperation({ summary: 'Rename, pause / resume, defaults, authentication options, own signing secret' })
  update(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: UpdateCustomIntegrationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.custom.update(p, id, dto, meta);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Delete(':id')
  remove(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.custom.remove(p, id, meta);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Post(':id/rotate-secret')
  @HttpCode(200)
  rotate(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    requireBrandOwner(p);
    return this.custom.rotateSecret(p, id, meta);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get(':id/mapping')
  getMapping(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    assertPermission(p, VIEW);
    return this.custom.getMapping(p, id);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Put(':id/mapping')
  @ApiOperation({ summary: 'Save the field mapping (validated; 400 INVALID_MAPPING lists every issue)' })
  setMapping(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: SetMappingDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.custom.setMapping(p, id, dto.mapping, meta);
  }

  @Access({ actors: ['staff', 'brand'] })
  @Get(':id/sample')
  @ApiOperation({ summary: 'The last payload this connection received' })
  sample(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    assertPermission(p, VIEW);
    return this.custom.sample(p, id);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Delete(':id/sample')
  clearSample(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.custom.clearSample(p, id);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Throttle(EDITOR_LIMIT)
  @Post(':id/suggest')
  @HttpCode(200)
  @ApiOperation({ summary: 'Suggest a mapping from a sample payload (the given one or the last received)' })
  suggest(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: SuggestDto) {
    return this.custom.suggest(p, id, dto.sample);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Throttle(EDITOR_LIMIT)
  @Post(':id/preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview a mapping against a sample: the would-be order (with zone and fees) or the precise rejection. Creates nothing.' })
  preview(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: PreviewDto) {
    return this.custom.preview(p, id, dto.sample, dto.mapping);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Throttle(EDITOR_LIMIT)
  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send test: run a payload through the real inbound path in dry-run mode (no order is created or cancelled)' })
  test(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: SuggestDto) {
    return this.custom.test(p, id, dto.sample);
  }
}
