import { Body, Controller, Delete, ForbiddenException, Get, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { config } from '../../config';
import { assertPermission } from '../users/access';
import { PluginConnectionsService } from './plugin-connections.service';
import { PluginPackageService } from './plugin-package.service';
import { PluginConnectDto, PluginSiteQueryDto } from './storefront.dto';
import { ownOrigin } from './widget-http';

/** The public address of this installation, as the caller reached it. */
export function publicBaseUrl(req: Request): string {
  return ownOrigin(req) ?? config.appUrl;
}

function apiKeyOnly(p: Principal) {
  if (p.kind !== 'apiKey') throw new ForbiddenException('An API key is required');
  return p;
}

@ApiTags('Store plugins')
@Controller({ path: 'plugins', version: '1' })
export class PluginsController {
  constructor(
    private readonly packages: PluginPackageService,
    private readonly connections: PluginConnectionsService,
  ) {}

  // ---------------------------------------------------------------- distribution (public)

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('woocommerce')
  @ApiOperation({ summary: 'GoTurtle for WooCommerce: current version, requirements and download link (the plugin checks this for updates)' })
  info(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const base = publicBaseUrl(req);
    const info = this.packages.info();
    const { sha256, zip } = this.packages.build(base);
    res.setHeader('Cache-Control', 'public, max-age=300');
    return { ...info, downloadUrl: `${base}/api/v1/plugins/woocommerce/download`, sha256, sizeBytes: zip.length, guideUrl: `${base}/brand/integrations/wordpress` };
  }

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('woocommerce/download')
  @ApiProduces('application/zip')
  @ApiOperation({ summary: 'Download the installable plugin zip (WordPress → Plugins → Add new → Upload plugin)' })
  download(@Req() req: Request, @Res() res: Response) {
    const { zip, fileName, sha256 } = this.packages.build(publicBaseUrl(req));
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('Content-Length', String(zip.length));
    res.setHeader('ETag', `"${sha256.slice(0, 32)}"`);
    res.setHeader('Cache-Control', 'no-cache');
    res.end(zip);
  }

  // ---------------------------------------------------------------- plugin ↔ GoTurtle (API key)

  @ApiSecurity('apiKey')
  @Access({ actors: ['apiKey'] })
  @Put('connection')
  @ApiOperation({
    summary:
      'Plugin: connect this store with its API key. Registers (or refreshes) one signed webhook on the store for order.status_changed and returns its signing secret, the brand, missing scopes and the latest plugin version. Safe to repeat.',
  })
  connect(@Body() dto: PluginConnectDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo, @Req() req: Request) {
    return this.connections.connect(apiKeyOnly(p), dto, meta, publicBaseUrl(req));
  }

  @ApiSecurity('apiKey')
  @Access({ actors: ['apiKey'] })
  @Get('connection')
  @ApiOperation({ summary: 'Plugin: connection status / heartbeat (404 when the store is not connected)' })
  status(@Query() q: PluginSiteQueryDto, @CurrentPrincipal() p: Principal, @Req() req: Request) {
    return this.connections.status(apiKeyOnly(p), q.platform, q.siteUrl, publicBaseUrl(req));
  }

  @ApiSecurity('apiKey')
  @Access({ actors: ['apiKey'] })
  @Delete('connection')
  @ApiOperation({ summary: 'Plugin: disconnect this store (removes the webhook the plugin registered)' })
  disconnect(@Query() q: PluginSiteQueryDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.connections.disconnect(apiKeyOnly(p), q.platform, q.siteUrl, meta);
  }

  // ---------------------------------------------------------------- brand portal / staff

  @ApiBearerAuth()
  @Access({ actors: ['staff', 'brand'] })
  @Get('connections')
  @ApiQuery({ name: 'brandId', required: false, description: 'Staff only' })
  @ApiOperation({ summary: 'Stores that connected through a plugin, with plugin version, last contact and webhook health' })
  list(@CurrentPrincipal() p: Principal, @Query('brandId') brandId?: string) {
    assertPermission(p, { staff: 'brands.read', brand: 'integrations.manage' });
    return this.connections.list(p, brandId);
  }
}
