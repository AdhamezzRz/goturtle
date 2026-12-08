import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import { DomainError } from '../../common/errors';
import { brandScope, type Principal } from '../../common/principal';
import { CreditNoteDto, EtaReasonDto, ListEtaDocumentsQuery, TaxProfileDto } from './e-invoicing.dto';
import { EInvoicingService } from './e-invoicing.service';

const Read = () => Access({ actors: ['staff'], permissions: ['finance.read'] });
const Manage = () => Access({ actors: ['staff'], permissions: ['finance.manage'] });

function sendJson(res: Response, out: { filename: string; content: string }) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
  res.send(out.content);
}

@ApiTags('ETA e-invoicing')
@ApiBearerAuth()
@Controller({ path: 'e-invoices', version: '1' })
export class EInvoicesController {
  constructor(private readonly eta: EInvoicingService) {}

  @Read()
  @Get()
  @ApiOperation({ summary: 'E-invoices and credit notes with their tax-authority status' })
  list(@Query() q: ListEtaDocumentsQuery) {
    return this.eta.list(q);
  }

  @Read()
  @Get('readiness')
  @ApiOperation({ summary: 'Issuer settings and adapters in use; what is missing before submitting' })
  readiness() {
    return this.eta.readiness();
  }

  @Read()
  @Get('tax-profiles/:brandId')
  taxProfile(@Param('brandId') brandId: string) {
    return this.eta.taxProfile(brandId);
  }

  @Manage()
  @Put('tax-profiles/:brandId')
  @ApiOperation({ summary: "Brand's tax identity as the receiver of e-invoices" })
  saveTaxProfile(@Param('brandId') brandId: string, @Body() dto: TaxProfileDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.eta.saveTaxProfile(brandId, dto, p, meta);
  }

  @Read()
  @Get('settlements/:settlementId/lines')
  @ApiOperation({ summary: 'Preview: the fee lines (delivery, COD fee, surcharge, time slot …) an e-invoice of this settlement would carry' })
  lines(@Param('settlementId') settlementId: string) {
    return this.eta.settlementLines(settlementId);
  }

  @Manage()
  @Post('settlements/:settlementId')
  @ApiOperation({ summary: 'Issue the e-invoice of an approved / paid settlement (idempotent)' })
  fromSettlement(@Param('settlementId') settlementId: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.eta.fromSettlement(settlementId, p, meta);
  }

  @Manage()
  @Post('run')
  @HttpCode(200)
  @ApiOperation({ summary: 'Process due documents now (sign, submit, poll) instead of waiting for the job' })
  run() {
    return this.eta.runDue().then((result) => ({ result }));
  }

  @Read()
  @Get(':id')
  detail(@Param('id') id: string) {
    return this.eta.detail(id);
  }

  @Read()
  @Get(':id/download')
  @Header('Cache-Control', 'no-store')
  async download(@Param('id') id: string, @Res() res: Response) {
    sendJson(res, await this.eta.download(id));
  }

  @Manage()
  @Post(':id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Submit now, or resubmit an invalid / rejected document rebuilt from the current settings and tax profile' })
  submit(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.eta.resubmit(id, p, meta);
  }

  @Manage()
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @Body() dto: EtaReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.eta.cancel(id, dto.reason, p, meta);
  }

  @Manage()
  @Post(':id/credit-notes')
  @ApiOperation({ summary: 'Credit note against a valid invoice (full, or a partial amount before VAT)' })
  creditNote(@Param('id') id: string, @Body() dto: CreditNoteDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.eta.creditNote(id, dto, p, meta);
  }
}

@ApiTags('ETA e-invoicing')
@ApiBearerAuth()
@Access({ actors: ['brand'], permissions: ['finance.read'] })
@Controller({ path: 'brand/e-invoices', version: '1' })
export class BrandEInvoicesController {
  constructor(private readonly eta: EInvoicingService) {}

  @Get()
  @ApiOperation({ summary: "Brand: its own tax invoices and credit notes" })
  list(@Query() q: ListEtaDocumentsQuery, @CurrentPrincipal() p: Principal) {
    return this.eta.list(q, brandScope(p));
  }

  @Get('tax-profile')
  taxProfile(@CurrentPrincipal() p: Principal) {
    return this.eta.taxProfile(brandScope(p)!);
  }

  @Put('tax-profile')
  @ApiOperation({ summary: 'Brand: update its tax registration number and address for e-invoices' })
  saveTaxProfile(@Body() dto: TaxProfileDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    if (p.kind !== 'user' || p.role !== 'BRAND_OWNER') throw new DomainError('OWNER_ONLY', 'Only the brand owner can change the tax details', HttpStatus.FORBIDDEN);
    return this.eta.saveTaxProfile(brandScope(p)!, dto, p, meta);
  }

  @Get(':id')
  detail(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.eta.detail(id, brandScope(p));
  }

  @Get(':id/download')
  @Header('Cache-Control', 'no-store')
  async download(@Param('id') id: string, @CurrentPrincipal() p: Principal, @Res() res: Response) {
    sendJson(res, await this.eta.download(id, brandScope(p)));
  }
}
