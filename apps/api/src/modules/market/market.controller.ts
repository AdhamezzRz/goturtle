import { Body, Controller, Delete, Get, Param, Patch, Post, Query, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { MARKET_MAX_BYTES, MarketService } from './market.service';
import { CreateStudyDto, CreateTaskDto, ListStudiesQuery, RenameStudyDto, UpdateTaskDto } from './market.dto';

/**
 * Market studies (Ops portal → Market): upload an online store's order export,
 * get where to launch first and what to do now, and work the launch board.
 * Staff only (analytics.read); brand, hero and customer principals get 403.
 */
@ApiTags('Market studies')
@ApiBearerAuth()
@Access({ actors: ['staff'], permissions: ['analytics.read'] })
@Controller({ path: 'market/studies', version: '1' })
export class MarketController {
  constructor(private readonly market: MarketService) {}

  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, name: { type: 'string' }, campaignDayMin: { type: 'integer' }, dropsPerHero: { type: 'integer' } } } })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MARKET_MAX_BYTES, files: 1 } }))
  @ApiOperation({ summary: 'Upload an order export (.xlsx or .csv, ≤ 15 MB, ≤ 100k rows) and save its market study (aggregates only)' })
  create(@UploadedFile() file: Express.Multer.File | undefined, @Body() dto: CreateStudyDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.market.create(file, dto, p, meta);
  }

  @Get()
  @ApiOperation({ summary: 'Studies (newest first) with launch-board progress' })
  list(@Query() q: ListStudiesQuery) {
    return this.market.list(q);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One study: summary (every number the page shows) and its launch tasks' })
  get(@Param('id') id: string) {
    return this.market.get(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename a study' })
  rename(@Param('id') id: string, @Body() dto: RenameStudyDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.market.rename(id, dto, p, meta);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a study and its board (super admin or the uploader)' })
  remove(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.market.remove(id, p, meta);
  }

  @Post(':id/tasks')
  @ApiOperation({ summary: 'Add a custom task to the launch board' })
  addTask(@Param('id') id: string, @Body() dto: CreateTaskDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.market.addTask(id, dto, p, meta);
  }

  @Patch(':id/tasks/:taskId')
  @ApiOperation({ summary: 'Move a task (status), set its owner role or due date' })
  updateTask(@Param('id') id: string, @Param('taskId') taskId: string, @Body() dto: UpdateTaskDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.market.updateTask(id, taskId, dto, p, meta);
  }
}
