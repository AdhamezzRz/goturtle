import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { Response } from 'express';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import { requireCourierId, type Principal } from '../../common/principal';
import { CashoutsService } from './cashouts.service';
import { HeroAdvancesService } from './hero-advances.service';
import {
  ApproveHeroAdvanceDto, ExportCashoutsDto, ListCashoutsQuery, ListHeroAdvancesQuery, PayCashoutDto, PayoutMethodDto, ReasonDto, RepayHeroAdvanceDto,
  RequestCashoutDto, RequestHeroAdvanceDto,
} from './payouts.dto';

class BalanceQuery {
  @ApiPropertyOptional({ description: 'Preview the fee for this amount (piasters)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000_000) amountCents?: number;
}

// ------------------------------------------------------------------ hero app

@ApiTags('Hero — balance & cash-out')
@ApiBearerAuth()
@Access({ actors: ['courier'] })
@Controller({ path: 'hero/cashouts', version: '1' })
export class HeroCashoutsController {
  constructor(private readonly cashouts: CashoutsService) {}

  @Get('balance')
  @ApiOperation({ summary: 'Available balance (earned and cleared, minus cash owed and holds), rules, fee preview and saved payout methods' })
  balance(@CurrentPrincipal() p: Principal, @Query() q: BalanceQuery) {
    return this.cashouts.overview(requireCourierId(p), q.amountCents);
  }

  @Get('methods')
  methods(@CurrentPrincipal() p: Principal) {
    return this.cashouts.listMethods(requireCourierId(p));
  }

  @Post('methods')
  @ApiOperation({ summary: 'Save a payout method: Vodafone Cash / other wallet number, InstaPay address or bank account' })
  addMethod(@CurrentPrincipal() p: Principal, @Body() dto: PayoutMethodDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.addMethod(requireCourierId(p), dto, p, meta);
  }

  @Post('methods/:id/default')
  @HttpCode(200)
  setDefault(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.setDefaultMethod(requireCourierId(p), id, p, meta);
  }

  @Delete('methods/:id')
  removeMethod(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.removeMethod(requireCourierId(p), id, p, meta);
  }

  @Get()
  @ApiOperation({ summary: "The hero's cash-out history" })
  list(@CurrentPrincipal() p: Principal, @Query() q: ListCashoutsQuery) {
    return this.cashouts.list(q, { courierId: requireCourierId(p) });
  }

  @Post()
  @ApiOperation({ summary: 'Request a cash-out (idempotent with idempotencyKey). INSTANT mode sends it at once; BATCH waits for Finance.' })
  request(@CurrentPrincipal() p: Principal, @Body() dto: RequestCashoutDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.request(requireCourierId(p), dto, p, meta);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel a cash-out Finance has not approved yet; the amount returns to the balance' })
  cancel(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.cancelOwn(requireCourierId(p), id, p, meta);
  }
}

@ApiTags('Hero — advances')
@ApiBearerAuth()
@Access({ actors: ['courier'] })
@Controller({ path: 'hero/advances', version: '1' })
export class HeroAdvancesController {
  constructor(private readonly advances: HeroAdvancesService) {}

  @Get()
  @ApiOperation({ summary: 'Advance eligibility and limit, the open advance with its repayment statement, and past advances' })
  overview(@CurrentPrincipal() p: Principal) {
    return this.advances.overview(requireCourierId(p));
  }

  @Post()
  @ApiOperation({ summary: 'Request a salary advance (one open advance at a time, up to the limit)' })
  request(@CurrentPrincipal() p: Principal, @Body() dto: RequestHeroAdvanceDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.advances.request(requireCourierId(p), dto, p, meta);
  }

  @Get(':id')
  detail(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    return this.advances.detail(id, { courierId: requireCourierId(p) });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.advances.cancelOwn(requireCourierId(p), id, p, meta);
  }
}

// ------------------------------------------------------------------ Ops

@ApiTags('Finance — hero cash-outs')
@ApiBearerAuth()
@Controller({ path: 'hero-payouts/cashouts', version: '1' })
export class CashoutsController {
  constructor(private readonly cashouts: CashoutsService) {}

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get()
  @ApiOperation({ summary: 'Cash-out queue with totals per status' })
  list(@Query() q: ListCashoutsQuery) {
    return this.cashouts.list(q);
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get('batches')
  batches() {
    return this.cashouts.listBatches();
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post('export')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create the bank / wallet portal file for approved cash-outs: { batch, filename, csv }' })
  export(@Body() dto: ExportCashoutsDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.exportBatch(dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get('batches/:id/file')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download a batch export again (CSV)' })
  async file(@Param('id') id: string, @Res() res: Response) {
    const out = await this.cashouts.batchFile(id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
    res.send(out.csv);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post('batches/:id/pay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark every exported cash-out of the batch paid with one reference' })
  payBatch(@Param('id') id: string, @Body() dto: PayCashoutDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.payBatch(id, dto.paymentReference?.trim() || null, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get('heroes/:courierId/balance')
  @ApiOperation({ summary: "A hero's balance breakdown as the hero sees it" })
  heroBalance(@Param('courierId') courierId: string) {
    return this.cashouts.balance(courierId);
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get(':id')
  get(@Param('id') id: string) {
    return this.cashouts.view(id);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/approve')
  @HttpCode(200)
  approve(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.approve(id, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.reject(id, dto.reason.trim(), p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/pay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark paid with the transfer reference: Dr cash-outs in transit / Cr bank (+ fee revenue)' })
  pay(@Param('id') id: string, @Body() dto: PayCashoutDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.pay(id, dto.paymentReference?.trim() || null, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/fail')
  @HttpCode(200)
  @ApiOperation({ summary: 'The transfer failed: the amount returns to the hero balance' })
  fail(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.cashouts.fail(id, dto.reason.trim(), p, meta);
  }
}

@ApiTags('Finance — hero advances')
@ApiBearerAuth()
@Controller({ path: 'hero-payouts/advances', version: '1' })
export class AdvancesOpsController {
  constructor(private readonly advances: HeroAdvancesService) {}

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get()
  list(@Query() q: ListHeroAdvancesQuery) {
    return this.advances.list(q);
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get('heroes/:courierId/eligibility')
  eligibility(@Param('courierId') courierId: string) {
    return this.advances.eligibility(courierId);
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get(':id')
  @ApiOperation({ summary: 'Advance with its repayment statement' })
  detail(@Param('id') id: string) {
    return this.advances.detail(id);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve and pay: Dr hero advance receivable / Cr bank (treasury when cash)' })
  approve(@Param('id') id: string, @Body() dto: ApproveHeroAdvanceDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.advances.approve(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.advances.reject(id, dto.reason.trim(), p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['payouts.manage'] })
  @Post(':id/repay')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record a repayment from the hero balance or cash at the hub' })
  repay(@Param('id') id: string, @Body() dto: RepayHeroAdvanceDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.advances.repayManually(id, dto, p, meta);
  }
}
