import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { assertPermission, requireBrandOwner } from '../users/access';
import { PublishableKeysService } from './publishable-keys.service';
import { CreatePublishableKeyDto, PublishableKeysQueryDto, UpdatePublishableKeyDto } from './storefront.dto';

@ApiTags('Website widgets')
@ApiBearerAuth()
@Controller({ path: 'publishable-keys', version: '1' })
export class PublishableKeysController {
  constructor(private readonly keys: PublishableKeysService) {}

  @Access({ actors: ['staff', 'brand'] })
  @Get()
  @ApiOperation({ summary: 'Publishable keys for website widgets (brand: own; staff: all, filter brandId). The key itself is public and always shown.' })
  list(@CurrentPrincipal() p: Principal, @Query() q: PublishableKeysQueryDto) {
    assertPermission(p, { staff: 'brands.read', brand: 'integrations.manage' });
    return this.keys.list(p, q);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Post()
  @ApiOperation({ summary: 'Brand owner: create a publishable key limited to the listed website origins' })
  create(@CurrentPrincipal() p: Principal, @Body() dto: CreatePublishableKeyDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.keys.create(requireBrandOwner(p).brandId, dto, p, meta);
  }

  @Access({ actors: ['brand'], permissions: ['integrations.manage'] })
  @Patch(':id')
  @ApiOperation({ summary: 'Brand owner: rename, change the allowed origins or the per-minute limit' })
  update(@CurrentPrincipal() p: Principal, @Param('id') id: string, @Body() dto: UpdatePublishableKeyDto, @RequestMeta() meta: RequestMetaInfo) {
    requireBrandOwner(p);
    return this.keys.update(p, id, dto, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['integrations.manage'] })
  @Post(':id/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Stop a publishable key from working (cannot be undone)' })
  revoke(@CurrentPrincipal() p: Principal, @Param('id') id: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.keys.revoke(p, id, meta);
  }
}
