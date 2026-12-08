import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { ListGatewayTxQuery, RefundDto, ResolveDto } from './paymob-live.dto';
import { PaymobLiveService } from './paymob-live.service';

const Read = () => Access({ actors: ['staff'], permissions: ['finance.read'] });
const Manage = () => Access({ actors: ['staff'], permissions: ['finance.manage'] });

@ApiTags('Payment gateway')
@ApiBearerAuth()
@Controller({ path: 'payments/gateway', version: '1' })
export class PaymobLiveController {
  constructor(private readonly paymob: PaymobLiveService) {}

  @Read()
  @Get('readiness')
  @ApiOperation({ summary: 'Paymob go-live checklist: keys, mode, callback URL, reconciliation' })
  readiness() {
    return this.paymob.readiness();
  }

  @Read()
  @Get('transactions')
  @ApiOperation({ summary: 'Every transaction the gateway reported, with its reconciliation status' })
  list(@Query() q: ListGatewayTxQuery) {
    return this.paymob.list(q);
  }

  @Read()
  @Get('transactions/:id')
  detail(@Param('id') id: string) {
    return this.paymob.detail(id);
  }

  @Manage()
  @Post('transactions/:id/refund')
  @HttpCode(200)
  @ApiOperation({ summary: 'Refund all or part of an online payment (reverses the ledger)' })
  refund(@Param('id') id: string, @Body() dto: RefundDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.paymob.refund(id, dto, p, meta, 'REFUND');
  }

  @Manage()
  @Post('transactions/:id/void')
  @HttpCode(200)
  @ApiOperation({ summary: 'Void a same-day payment' })
  void(@Param('id') id: string, @Body() dto: RefundDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.paymob.refund(id, { reason: dto.reason }, p, meta, 'VOID');
  }

  @Manage()
  @Post('transactions/:id/resolve')
  @HttpCode(200)
  resolve(@Param('id') id: string, @Body() dto: ResolveDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.paymob.resolve(id, dto.note, p, meta);
  }

  @Manage()
  @Post('reconcile')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run the reconciliation now' })
  reconcile() {
    return this.paymob.reconcile().then((result) => ({ result }));
  }
}
