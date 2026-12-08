import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { DomainError } from '../../common/errors';
import { PageQuery } from '../../common/pagination';
import { hmacSha256, safeEqual } from '../../common/crypto';
import { parseWhatsAppStatuses } from '../notifications/providers/implementations';
import { parseWhatsAppWebhook } from '../delivery-integrity/public.controllers';
import { MessagingService } from './messaging.service';
import { PreferencesService } from './preferences.service';
import { ReturnsService } from './returns.service';
import { BotService } from './bot.service';
import { InsightsService } from './insights.service';
import {
  BotResetDto, BotSessionsQuery, BotSimulateDto, CreateReturnRequestDto, DeliveryPreferencesDto, DeliveryStatsQuery, InsightsQuery, OptOutDto,
  RejectReturnDto, ReturnDecisionDto, ReturnListQuery, ReturnPolicyDto, ReturnPolicyQuery,
} from './customer-experience.dto';

/** Per IP and route. Mobile carriers put many customers behind one address, so this is a flood guard, not a per-person quota. */
const CUSTOMER_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const CUSTOMER_READ = { default: { limit: 120, ttl: 60_000 } };

// ---------------------------------------------------------------------------
//  Customer (tracking page)
// ---------------------------------------------------------------------------

@ApiTags('Tracking')
@ApiBearerAuth()
@Access({ actors: ['customer'] })
@Controller({ path: 'track', version: '1' })
export class CustomerSelfServiceController {
  constructor(
    private readonly preferences: PreferencesService,
    private readonly returns: ReturnsService,
  ) {}

  @Throttle(CUSTOMER_READ)
  @Get(':trackingNumber/preferences')
  @ApiOperation({ summary: 'Customer: delivery preferences of the shipment (and the ones remembered from earlier orders)' })
  getPreferences(@Param('trackingNumber') tn: string, @CurrentPrincipal() p: Principal) {
    return this.preferences.forCustomer(tn, p);
  }

  @Throttle(CUSTOMER_LIMIT)
  @Put(':trackingNumber/preferences')
  @ApiOperation({ summary: 'Customer: set delivery preferences (only before the parcel is out for delivery)' })
  setPreferences(@Param('trackingNumber') tn: string, @Body() dto: DeliveryPreferencesDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.preferences.saveForCustomer(tn, dto, p, meta);
  }

  @Throttle(CUSTOMER_READ)
  @Get(':trackingNumber/returns')
  @ApiOperation({ summary: "Customer: can this delivered order be returned (the brand's window, reasons, fee) and its return requests" })
  getReturns(@Param('trackingNumber') tn: string, @CurrentPrincipal() p: Principal) {
    return this.returns.forCustomer(tn, p);
  }

  @Throttle(CUSTOMER_LIMIT)
  @Post(':trackingNumber/returns')
  @ApiOperation({ summary: 'Customer: ask for a return or an exchange' })
  requestReturn(@Param('trackingNumber') tn: string, @Body() dto: CreateReturnRequestDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.returns.requestForCustomer(tn, dto, p, meta);
  }

  @Throttle(CUSTOMER_LIMIT)
  @Post(':trackingNumber/returns/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Customer: withdraw a request that the brand has not decided yet' })
  cancelReturn(@Param('trackingNumber') tn: string, @Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.returns.cancelForCustomer(tn, id, p);
  }
}

// ---------------------------------------------------------------------------
//  Delivery preferences for Ops, brands and heroes
// ---------------------------------------------------------------------------

@ApiTags('Delivery preferences')
@ApiBearerAuth()
@Controller({ version: '1' })
export class DeliveryPreferencesController {
  constructor(private readonly preferences: PreferencesService) {}

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get('orders/:id/delivery-preferences')
  @ApiOperation({ summary: "The customer's delivery preferences for an order" })
  forOrder(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.preferences.forOrder(id, p);
  }

  @Access({ actors: ['staff'], permissions: ['orders.update'] })
  @Put('orders/:id/delivery-preferences')
  @ApiOperation({ summary: 'Ops: record preferences the customer gave by phone (same rules as the tracking page)' })
  setForOrder(@Param('id') id: string, @Body() dto: DeliveryPreferencesDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.preferences.saveByStaff(id, dto, p, meta);
  }

  @Access({ actors: ['courier'] })
  @Get('hero/orders/:id/delivery-preferences')
  @ApiOperation({ summary: 'Hero: delivery preferences of an order on my route' })
  forHero(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.preferences.forHero(id, p);
  }
}

// ---------------------------------------------------------------------------
//  Returns (Brand portal + Ops)
// ---------------------------------------------------------------------------

@ApiTags('Returns')
@ApiBearerAuth()
@Controller({ path: 'returns', version: '1' })
export class ReturnsController {
  constructor(private readonly returns: ReturnsService) {}

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get('policy')
  @ApiOperation({ summary: "The brand's return policy (window, reasons, who pays, exchanges, auto-approve)" })
  policy(@Query() q: ReturnPolicyQuery, @CurrentPrincipal() p: Principal) {
    return this.returns.getPolicy(p, q.brandId);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.update'] })
  @Put('policy')
  @ApiOperation({ summary: "Change the brand's return policy" })
  setPolicy(@Body() dto: ReturnPolicyDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.returns.setPolicy(p, dto, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get()
  @ApiOperation({ summary: 'Return and exchange requests (brands see their own; Ops sees all)' })
  list(@Query() q: ReturnListQuery, @CurrentPrincipal() p: Principal) {
    return this.returns.list(q, p);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get(':id')
  detail(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.returns.detail(id, p);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.update'] })
  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve: creates the pickup (return) or replacement (exchange) order' })
  approve(@Param('id') id: string, @Body() dto: ReturnDecisionDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.returns.approve(id, p, dto.note, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.update'] })
  @Post(':id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reject with a reason the customer will see' })
  reject(@Param('id') id: string, @Body() dto: RejectReturnDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.returns.reject(id, p, dto.note, meta);
  }
}

// ---------------------------------------------------------------------------
//  Message delivery (Ops)
// ---------------------------------------------------------------------------

@ApiTags('Messaging')
@ApiBearerAuth()
@Controller({ path: 'messaging', version: '1' })
export class MessagingController {
  constructor(private readonly messaging: MessagingService) {}

  @Access({ actors: ['staff'], permissions: ['audit.read'] })
  @Get('delivery-stats')
  @ApiOperation({ summary: 'Sent / delivered / read / failed by channel, template and day' })
  stats(@Query() q: DeliveryStatsQuery) {
    return this.messaging.stats(q);
  }

  @Access({ actors: ['staff'], permissions: ['audit.read'] })
  @Get('opt-outs')
  @ApiOperation({ summary: 'Phones that asked to stop update messages' })
  optOuts(@Query() q: PageQuery) {
    return this.messaging.listOptOuts(q);
  }

  @Access({ actors: ['staff'], permissions: ['tickets.manage'] })
  @Post('opt-outs')
  @ApiOperation({ summary: 'Stop update messages to a phone (the customer asked by phone or ticket)' })
  async optOut(@Body() dto: OptOutDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    const created = await this.messaging.optOut(dto.phone, 'OPS', { note: dto.note, principal: p, meta });
    return { ok: true, created };
  }

  @Access({ actors: ['staff'], permissions: ['tickets.manage'] })
  @Delete('opt-outs/:id')
  @ApiOperation({ summary: 'Allow update messages again' })
  removeOptOut(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.messaging.removeOptOut(id, p, meta);
  }
}

// ---------------------------------------------------------------------------
//  WhatsApp Cloud webhook: delivery receipts + customer messages
// ---------------------------------------------------------------------------

@ApiTags('Integrations')
@Controller({ path: 'integrations/whatsapp', version: '1' })
export class WhatsAppWebhookController {
  constructor(
    private readonly messaging: MessagingService,
    private readonly bot: BotService,
  ) {}

  @Public()
  @SkipThrottle()
  @Get('webhook')
  @ApiOperation({ summary: 'Meta webhook verification (hub.challenge) with WHATSAPP_VERIFY_TOKEN' })
  verify(@Query() q: Record<string, string>, @Res() res: Response) {
    const token = process.env.WHATSAPP_VERIFY_TOKEN;
    if (token && q['hub.mode'] === 'subscribe' && typeof q['hub.verify_token'] === 'string' && safeEqual(q['hub.verify_token'], token)) {
      res.status(200).type('text/plain').send(String(q['hub.challenge'] ?? ''));
      return;
    }
    res.status(403).json({ code: 'INVALID_VERIFY_TOKEN', message: 'Verification failed' });
  }

  @Public()
  @SkipThrottle()
  @Post('webhook')
  @HttpCode(200)
  @ApiOperation({
    summary: 'WhatsApp Cloud API webhook: sent / delivered / read / failed receipts and customer messages (bot). X-Hub-Signature-256 = HMAC-SHA256 of the raw body with WHATSAPP_APP_SECRET',
  })
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Body() body: Record<string, unknown>) {
    const secret = process.env.WHATSAPP_APP_SECRET;
    if (!secret) throw new DomainError('WEBHOOK_NOT_CONFIGURED', 'WHATSAPP_APP_SECRET is not configured', HttpStatus.SERVICE_UNAVAILABLE);
    const header = req.headers['x-hub-signature-256'];
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(body ?? {}));
    const expected = `sha256=${hmacSha256(secret, raw.toString('utf8'))}`;
    if (typeof header !== 'string' || !safeEqual(header, expected)) throw new DomainError('INVALID_SIGNATURE', 'Invalid webhook signature', HttpStatus.UNAUTHORIZED);
    const receipts = await this.messaging.applyReceipts(parseWhatsAppStatuses(body));
    const messages = parseWhatsAppWebhook(body);
    const results = [];
    for (const m of messages) results.push(await this.bot.inbound(m));
    return { receipts, received: messages.length, results };
  }
}

// ---------------------------------------------------------------------------
//  Bot simulator and conversations (Ops)
// ---------------------------------------------------------------------------

@ApiTags('WhatsApp bot')
@ApiBearerAuth()
@Controller({ path: 'bot', version: '1' })
export class BotController {
  constructor(private readonly bot: BotService) {}

  @Access({ actors: ['staff'], permissions: ['orders.update'] })
  @Post('simulate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Talk to the bot as a customer phone. Nothing is sent to the phone, but choices act on its real orders' })
  simulate(@Body() dto: BotSimulateDto) {
    return this.bot.simulate(dto.phone, dto.text);
  }

  @Access({ actors: ['staff'], permissions: ['orders.update'] })
  @Post('simulate/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Forget the simulator conversation of a phone' })
  reset(@Body() dto: BotResetDto) {
    return this.bot.reset(dto.phone);
  }

  @Access({ actors: ['staff'], permissions: ['orders.read'] })
  @Get('sessions')
  @ApiOperation({ summary: 'Recent bot conversations' })
  sessions(@Query() q: BotSessionsQuery) {
    return this.bot.sessions(q);
  }

  @Access({ actors: ['staff'], permissions: ['orders.read'] })
  @Get('sessions/:id/messages')
  messages(@Param('id') id: string) {
    return this.bot.messages(id);
  }
}

// ---------------------------------------------------------------------------
//  Brand insights
// ---------------------------------------------------------------------------

@ApiTags('Insights')
@ApiBearerAuth()
@Controller({ path: 'insights', version: '1' })
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Access({ actors: ['staff', 'brand'], permissions: ['analytics.read'] })
  @Get('brand')
  @ApiOperation({ summary: 'Delivery success, first-attempt rate, failure reasons, returns, speed and COD for one brand (a brand always sees its own)' })
  brand(@Query() q: InsightsQuery, @CurrentPrincipal() p: Principal) {
    return this.insights.brand(q, p);
  }
}
