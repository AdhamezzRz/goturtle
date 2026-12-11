import { Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProduces, ApiQuery, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Access, CurrentPrincipal, Public } from '../../common/decorators';
import { hmacSha256, safeEqual } from '../../common/crypto';
import { DomainError, notFound } from '../../common/errors';
import { brandScope, type Principal } from '../../common/principal';
import { config } from '../../config';
import { OrdersService } from '../orders/orders.service';
import { renderLabelsHtml, type LabelData } from './label-render';
import { publicBaseUrl } from './plugins.controller';

export const LABEL_LINK_TTL_SECONDS = 15 * 60;
const PRINT_SCRIPT = '/widgets/v1/label-print.js';

const sign = (orderId: string, brandId: string, exp: number) => hmacSha256(config.jwt.accessSecret, `label-link:${orderId}:${brandId}:${exp}`);

export function labelToken(orderId: string, brandId: string, now = Date.now()): { token: string; expiresAt: Date } {
  const exp = Math.floor(now / 1000) + LABEL_LINK_TTL_SECONDS;
  return { token: `${orderId}.${brandId}.${exp}.${sign(orderId, brandId, exp)}`, expiresAt: new Date(exp * 1000) };
}

function readLabelToken(token: string | undefined): { orderId: string; brandId: string } {
  const [orderId, brandId, expRaw, mac] = (token ?? '').split('.');
  const exp = Number(expRaw);
  const bad = new DomainError('LABEL_LINK_INVALID', 'This label link is not valid — request a new one', HttpStatus.FORBIDDEN);
  if (!orderId || !brandId || !mac || !Number.isFinite(exp)) throw bad;
  if (!safeEqual(sign(orderId, brandId, exp), mac)) throw bad;
  if (exp * 1000 < Date.now()) throw new DomainError('LABEL_LINK_EXPIRED', 'This label link has expired — request a new one', HttpStatus.GONE);
  return { orderId, brandId };
}

/**
 * Printable shipping labels for integrations: the existing POST /orders/labels
 * returns label *data* for the portals; these routes return a ready-to-print
 * 4×6 page, and a short-lived link a back-office (e.g. wp-admin) can open in a
 * browser without ever exposing the API key.
 */
@ApiTags('Orders')
@Controller({ version: '1' })
export class LabelsController {
  constructor(private readonly orders: OrdersService) {}

  @ApiBearerAuth()
  @ApiSecurity('apiKey')
  @Access({ actors: ['staff', 'brand', 'apiKey'], permissions: ['orders.read'] })
  @Get('orders/:id/label')
  @ApiProduces('text/html', 'application/json')
  @ApiQuery({ name: 'format', required: false, enum: ['html', 'json'], description: 'html (default): printable 4×6 page · json: the label fields' })
  @ApiOperation({ summary: 'Shipping label for one order: printable HTML (barcode included) or JSON' })
  async label(@Param('id') id: string, @Query('format') format: string | undefined, @CurrentPrincipal() p: Principal, @Res({ passthrough: true }) res: Response) {
    const label = await this.one(id, p);
    if (format === 'json') return label;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return renderLabelsHtml([label as unknown as LabelData], { printScriptUrl: PRINT_SCRIPT });
  }

  @ApiBearerAuth()
  @ApiSecurity('apiKey')
  @Access({ actors: ['staff', 'brand', 'apiKey'], permissions: ['orders.read'] })
  @Post('orders/:id/label-link')
  @HttpCode(200)
  @ApiOperation({ summary: `A link to the printable label that works in any browser for ${LABEL_LINK_TTL_SECONDS / 60} minutes (no API key in the URL)` })
  async labelLink(@Param('id') id: string, @CurrentPrincipal() p: Principal, @Req() req: Request) {
    const label = await this.one(id, p);
    const brandId = brandScope(p) ?? (await this.orders.detail(id, p)).brandId;
    const { token, expiresAt } = labelToken(label.id, brandId);
    return { url: `${publicBaseUrl(req)}/api/v1/labels/print?token=${encodeURIComponent(token)}`, expiresAt, trackingNumber: label.trackingNumber };
  }

  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('labels/print')
  @ApiProduces('text/html')
  @ApiOperation({ summary: 'Opens a label from a label-link token (public, short-lived)' })
  async print(@Query('token') token: string | undefined, @Res({ passthrough: true }) res: Response) {
    const { orderId, brandId } = readLabelToken(token);
    const scoped: Principal = { kind: 'apiKey', apiKeyId: 'label-link', name: 'label link', brandId, actorType: 'API', permissions: [] };
    const label = await this.one(orderId, scoped);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return renderLabelsHtml([label as unknown as LabelData], { printScriptUrl: PRINT_SCRIPT });
  }

  private async one(id: string, p: Principal) {
    const { labels } = await this.orders.labels([id], p);
    if (!labels.length) throw notFound('Order', id);
    return labels[0];
  }
}
