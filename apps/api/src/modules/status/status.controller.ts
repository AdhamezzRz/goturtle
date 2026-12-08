import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { CreateIncidentDto, IncidentsQueryDto, IncidentUpdateDto } from './status.dto';
import { StatusService } from './status.service';

const OPS = { actors: ['staff'] as Array<'staff'>, permissions: ['settings.manage'] as Array<'settings.manage'> };

@ApiTags('Status')
@Controller({ path: 'status', version: '1' })
export class StatusController {
  constructor(private readonly status: StatusService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Public status page: overall state, components with 90-day uptime bars, open and recent incidents (cached 20 s)' })
  publicStatus() {
    return this.status.publicStatus();
  }

  @ApiBearerAuth()
  @Access(OPS)
  @Get('details')
  @ApiOperation({ summary: 'Ops: live checks with internal facts (providers, failing jobs) and the uptime history' })
  details() {
    return this.status.details();
  }

  @ApiBearerAuth()
  @Access(OPS)
  @Get('incidents')
  @ApiOperation({ summary: 'Ops: every incident, open ones first' })
  incidents(@Query() q: IncidentsQueryDto) {
    return this.status.listIncidents(q);
  }

  @ApiBearerAuth()
  @Access(OPS)
  @Post('incidents')
  @ApiOperation({ summary: 'Ops: post an incident (or planned maintenance) on the public status page' })
  create(@Body() dto: CreateIncidentDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.status.createIncident(dto, p, meta);
  }

  @ApiBearerAuth()
  @Access(OPS)
  @Post('incidents/:id/updates')
  @HttpCode(200)
  @ApiOperation({ summary: 'Ops: post an update; status RESOLVED closes the incident' })
  update(@Param('id') id: string, @Body() dto: IncidentUpdateDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.status.addUpdate(id, dto, p, meta);
  }

  @ApiBearerAuth()
  @Access(OPS)
  @Delete('incidents/:id')
  @ApiOperation({ summary: 'Ops: delete an incident posted by mistake' })
  remove(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.status.removeIncident(id, p, meta);
  }
}
