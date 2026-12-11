import { Controller, Get, Param, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { DomainError } from '../../common/errors';
import { NetworkService } from '../network/network.service';
import { PricingService } from '../pricing/pricing.service';
import { TrackingService } from '../tracking/tracking.service';
import { PublishableKeysService } from './publishable-keys.service';
import { WidgetQuoteQueryDto } from './storefront.dto';

/**
 * Read-only endpoints behind the embeddable website widgets (/widgets/v1/goturtle.js).
 * They are called from merchants' own pages, so `storefrontCrossOrigin` (main.ts)
 * opens CORS for this prefix. Nothing here reads a session, and the responses are
 * trimmed to what a shopper may see.
 */
@ApiTags('Website widgets')
@Controller({ path: 'widgets', version: '1' })
export class WidgetsController {
  constructor(
    private readonly keys: PublishableKeysService,
    private readonly network: NetworkService,
    private readonly pricing: PricingService,
    private readonly tracking: TrackingService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('areas')
  @ApiOperation({ summary: 'Areas GoTurtle delivers to (for an area picker). Public, cacheable for an hour.' })
  async areas(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const zones = await this.network.serviceableZones();
    return {
      areas: zones
        .map((z) => ({ id: z.id, code: z.code, nameEn: z.nameEn, nameAr: z.nameAr, city: { nameEn: z.city.nameEn, nameAr: z.city.nameAr }, etaHours: z.slaHours }))
        .sort((a, b) => a.city.nameEn.localeCompare(b.city.nameEn) || a.nameEn.localeCompare(b.nameEn)),
    };
  }

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Get('quote')
  @ApiOperation({
    summary: 'Delivery fee for an area, priced on the brand rate card. Needs a publishable key (gt_pk_…) and an allowed website origin.',
  })
  async quote(@Query() q: WidgetQuoteQueryDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    let key: { id: string; brandId: string; name: string };
    try {
      key = await this.keys.authorize(req, q.pk);
    } catch (err) {
      const wait = err instanceof DomainError ? (err.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds : undefined;
      if (wait) res.setHeader('Retry-After', String(wait));
      throw err;
    }
    // Priced exactly like the brand's own quote: a brand-scoped principal with no permissions.
    const principal: Principal = { kind: 'apiKey', apiKeyId: key.id, name: `publishable key ${key.name}`, brandId: key.brandId, actorType: 'API', permissions: [] };
    const paymentMethod = q.paymentMethod ?? 'COD';
    const result = await this.pricing.quoteFor(
      { zoneId: q.zoneId, serviceLevel: q.serviceLevel, weightGrams: q.weightGrams, paymentMethod, codAmountCents: q.codAmountCents ?? 0 },
      principal,
    );
    res.setHeader('Cache-Control', 'private, max-age=300');
    return {
      area: { id: result.zone.id, nameEn: result.zone.nameEn, nameAr: result.zone.nameAr, city: { nameEn: result.zone.city.nameEn, nameAr: result.zone.city.nameAr } },
      serviceLevel: result.input.serviceLevel,
      paymentMethod,
      currency: 'EGP',
      feeCents: result.quote.totalFeesCents,
      codFeeCents: result.quote.codFeeCents,
      vatIncluded: true,
      etaHours: result.lane?.promiseHours ?? result.zone.slaHours,
    };
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('track/:trackingNumber')
  @ApiOperation({ summary: 'Shipment status and timeline for the tracking widget (same public data as the tracking page).' })
  async track(@Param('trackingNumber') trackingNumber: string, @Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    const t = await this.tracking.track(trackingNumber);
    return {
      trackingNumber: t.trackingNumber,
      status: t.status,
      statusLabel: t.statusLabel,
      tone: t.tone,
      step: t.step,
      steps: t.steps,
      exception: t.exception,
      brand: { name: t.brand.name },
      destination: t.destination,
      eta: t.eta,
      deliveredAt: t.deliveredAt,
      attempts: t.attempts,
      timeline: t.timeline.filter((e) => e.isStatusChange).map((e) => ({ status: e.status, label: e.label, at: e.at })),
    };
  }
}
