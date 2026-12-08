import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { IntercityService } from './intercity.service';
import { ManifestsService } from './manifests.service';
import { CandidatesQuery, CreateManifestDto, DispatchManifestDto, ManifestListQuery, ReceiveScanDto, ScanIntoBagDto, SealBagDto, UpdateLaneDto } from './linehaul.dto';

const READ = { actors: ['staff'], permissions: ['orders.read'] } as Parameters<typeof Access>[0];
const FLOOR = { actors: ['staff'], permissions: ['hubs.scan'] } as Parameters<typeof Access>[0];
const SETUP = { actors: ['staff'], permissions: ['network.manage'] } as Parameters<typeof Access>[0];

class HubQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) hubId?: string;
}

@ApiTags('Line-haul — metros & lanes')
@ApiBearerAuth()
@Controller({ path: 'linehaul', version: '1' })
export class IntercityController {
  constructor(private readonly intercity: IntercityService) {}

  @Access({ actors: ['staff', 'brand', 'apiKey'], permissions: ['network.read'] })
  @Get('metros')
  @ApiOperation({ summary: 'Metros (Greater Cairo, Alexandria …) with their cities, hubs and gateway hub — the city filter options' })
  metros() {
    return this.intercity.listMetros();
  }

  @Access({ actors: ['staff', 'brand', 'apiKey'], permissions: ['network.read'] })
  @Get('lanes')
  @ApiOperation({ summary: 'Intercity lanes: pricing tier, door-to-door promise and the daily truck cut-off' })
  lanes() {
    return this.intercity.listLanes();
  }

  @Access(SETUP)
  @Patch('lanes/:id')
  updateLane(@Param('id') id: string, @Body() dto: UpdateLaneDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.intercity.updateLane(id, dto, p, meta);
  }

  @Access(SETUP)
  @Post('network/alexandria')
  @HttpCode(200)
  @ApiOperation({ summary: 'Open Alexandria: city, hub, zones, metros and the Cairo ↔ Alexandria lanes (idempotent)' })
  openAlexandria(@CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.intercity.seedAlexandria(p, meta);
  }
}

@ApiTags('Line-haul — transfer manifests')
@ApiBearerAuth()
@Controller({ path: 'linehaul/manifests', version: '1' })
export class ManifestsController {
  constructor(private readonly manifests: ManifestsService) {}

  @Access(READ)
  @Get()
  list(@Query() q: ManifestListQuery) {
    return this.manifests.list(q);
  }

  @Access(READ)
  @Get('overview')
  @ApiOperation({ summary: 'Counters for a hub: open and travelling manifests, trucks arriving, parcels waiting for a transfer' })
  overview(@Query() q: HubQuery, @CurrentPrincipal() p: Principal) {
    return this.manifests.overview(p, q.hubId);
  }

  @Access(READ)
  @Get('candidates')
  @ApiOperation({ summary: 'Parcels at the hub that belong to another hub and are not on a manifest yet, grouped by destination' })
  candidates(@Query() q: CandidatesQuery, @CurrentPrincipal() p: Principal) {
    return this.manifests.candidates(q, p);
  }

  @Access(FLOOR)
  @Post()
  @ApiOperation({ summary: 'Open a manifest (truck run) from one hub to another' })
  create(@Body() dto: CreateManifestDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.create(dto, p, meta);
  }

  @Access(READ)
  @Get(':id')
  @ApiOperation({ summary: 'Manifest with its bags and parcels' })
  get(@Param('id') id: string) {
    return this.manifests.detail(id);
  }

  @Access(FLOOR)
  @Post(':id/bags')
  addBag(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.addBag(id, p, meta);
  }

  @Access(FLOOR)
  @Post(':id/scan')
  @HttpCode(200)
  @ApiOperation({ summary: 'Scan a parcel into a bag (loading hub)' })
  scan(@Param('id') id: string, @Body() dto: ScanIntoBagDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.scanIntoBag(id, dto, p, meta);
  }

  @Access(FLOOR)
  @Delete(':id/items/:itemId')
  removeItem(@Param('id') id: string, @Param('itemId') itemId: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.removeItem(id, itemId, p, meta);
  }

  @Access(FLOOR)
  @Post(':id/bags/:bagId/seal')
  @HttpCode(200)
  seal(@Param('id') id: string, @Param('bagId') bagId: string, @Body() dto: SealBagDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.sealBag(id, bagId, dto, p, meta);
  }

  @Access(FLOOR)
  @Post(':id/dispatch')
  @HttpCode(200)
  @ApiOperation({ summary: 'The truck leaves: bags sealed, parcels in transit, customers see “on the way to …”' })
  dispatch(@Param('id') id: string, @Body() dto: DispatchManifestDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.dispatch(id, dto, p, meta);
  }

  @Access(FLOOR)
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.cancel(id, p, meta);
  }

  @Access(FLOOR)
  @Post(':id/receive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Receiving hub scans a bag or a parcel off the truck (damaged flag, extras recorded)' })
  receive(@Param('id') id: string, @Body() dto: ReceiveScanDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.receiveScan(id, dto, p, meta);
  }

  @Access(FLOOR)
  @Post(':id/complete')
  @HttpCode(200)
  @ApiOperation({ summary: 'Close receiving: parcels not scanned are marked missing' })
  complete(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.manifests.complete(id, p, meta);
  }
}
