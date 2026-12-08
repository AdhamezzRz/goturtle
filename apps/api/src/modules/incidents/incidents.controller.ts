import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import { requireCourierId, type Principal } from '../../common/principal';
import { IncidentsService } from './incidents.service';
import { CreateIncidentDto, IncidentLocationDto, IncidentsQueryDto, ResolveIncidentDto } from './incidents.dto';

/** Hero side: SOS, "report a problem", live position while an SOS is open, "I'm safe". */
@ApiTags('Hero app')
@ApiBearerAuth()
@Access({ actors: ['courier'] })
@Controller({ path: 'hero/incidents', version: '1' })
export class HeroIncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get('contacts')
  @ApiOperation({ summary: 'Numbers for the SOS screen (GoTurtle Ops, police, ambulance) and the live-position interval' })
  contacts(@CurrentPrincipal() p: Principal) {
    return this.incidents.contacts(requireCourierId(p));
  }

  @Get()
  @ApiOperation({ summary: 'My reports of the last 30 days (active ones first)' })
  list(@CurrentPrincipal() p: Principal) {
    return this.incidents.listMine(requireCourierId(p));
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Send an SOS or report a problem (an open SOS or the same clientRef is returned instead of a duplicate: reused=true)' })
  create(@CurrentPrincipal() p: Principal, @Body() dto: CreateIncidentDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.incidents.create(p, requireCourierId(p), dto, meta);
  }

  @Post(':id/location')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({ summary: 'Stream my position while the incident is open (one point every ≥ 5 s → 429 LOCATION_TOO_FREQUENT)' })
  location(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: IncidentLocationDto) {
    return this.incidents.addPosition(requireCourierId(p), id, dto);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: "I'm safe — close my SOS / withdraw my report" })
  cancel(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.incidents.cancel(p, requireCourierId(p), id, meta);
  }
}

/** Ops side: everyone with live hero tracking (ops managers, dispatchers, support, admins). */
@ApiTags('Incidents')
@ApiBearerAuth()
@Access({ actors: ['staff'], permissions: ['couriers.track'] })
@Controller({ path: 'incidents', version: '1' })
export class IncidentsController {
  constructor(private readonly incidents: IncidentsService) {}

  @Get()
  @ApiOperation({ summary: 'Hero incidents, active SOS first (filters: status active|open|acknowledged|resolved, type, hubId, courierId, q)' })
  list(@Query() q: IncidentsQueryDto) {
    return this.incidents.list(q);
  }

  @Get('live')
  @ApiOperation({ summary: 'Cheap poll for the Ops shell: active SOS alerts and open/acknowledged counts' })
  live() {
    return this.incidents.live();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Incident with the hero (phone), hub, linked order, ticket and the last positions' })
  detail(@Param('id') id: string) {
    return this.incidents.detail(id);
  }

  @Post(':id/acknowledge')
  @HttpCode(200)
  @ApiOperation({ summary: 'I am on it — tells the hero Ops has seen the report' })
  acknowledge(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.incidents.acknowledge(p, id, meta);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Close the incident with a note (shown to the hero); its support ticket is resolved too' })
  resolve(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: ResolveIncidentDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.incidents.resolve(p, id, dto, meta);
  }
}
