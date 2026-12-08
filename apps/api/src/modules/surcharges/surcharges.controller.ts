import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Permission } from '@goturtle/shared';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { requireAnyPermission } from '../orders/ops-kit';
import { SimulateSurchargeDto, SurchargeRuleDto, UpdateSurchargeRuleDto } from './surcharges.dto';
import { SurchargesService } from './surcharges.service';

const READ_PERMS: Permission[] = ['pricing.manage', 'finance.read'];
const CanManage = () => Access({ actors: ['staff'], permissions: ['pricing.manage'] });

@ApiTags('Peak-day surcharges')
@ApiBearerAuth()
@Controller({ path: 'surcharges', version: '1' })
export class SurchargesController {
  constructor(private readonly surcharges: SurchargesService) {}

  @Access({ actors: ['staff'] })
  @Get('rules')
  @ApiOperation({ summary: 'Every surcharge rule, with the stacking policy and cap in force' })
  list(@CurrentPrincipal() p: Principal) {
    requireAnyPermission(p, READ_PERMS);
    return this.surcharges.list();
  }

  @Access({ actors: ['staff'] })
  @Get('rules/:id')
  get(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    requireAnyPermission(p, READ_PERMS);
    return this.surcharges.get(id);
  }

  @CanManage()
  @Post('rules')
  @ApiOperation({ summary: 'Create a rule: when it applies (dates, weekdays, hours, zones, service types, brands, busy threshold) and what it adds (flat or % of the base fee)' })
  create(@Body() dto: SurchargeRuleDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.surcharges.create(dto, p, meta);
  }

  @CanManage()
  @Patch('rules/:id')
  update(@Param('id') id: string, @Body() dto: UpdateSurchargeRuleDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.surcharges.update(id, dto, p, meta);
  }

  @CanManage()
  @Delete('rules/:id')
  remove(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.surcharges.remove(id, p, meta);
  }

  @Access({ actors: ['staff'] })
  @Post('simulate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Simulator: what an order would cost for a zone, brand, day and hour, and which rules applied' })
  simulate(@Body() dto: SimulateSurchargeDto, @CurrentPrincipal() p: Principal) {
    requireAnyPermission(p, READ_PERMS);
    return this.surcharges.simulate(dto);
  }
}
