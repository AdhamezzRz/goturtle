import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Post, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, MaxLength } from 'class-validator';
import { createReadStream } from 'node:fs';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { BackupsService } from './backups.service';

export class RestoreBackupDto {
  @ApiProperty({ example: 'RESTORE 20261208-030012', description: 'The confirmationPhrase of the backup, typed by the person' })
  @IsString()
  @MaxLength(60)
  confirmation!: string;
}

function superAdmin(p: Principal) {
  if (p.kind !== 'user' || p.role !== 'SUPER_ADMIN') throw new ForbiddenException('Super admin only');
}

@ApiTags('Backups')
@ApiBearerAuth()
@Controller({ path: 'backups', version: '1' })
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Get()
  @ApiOperation({ summary: 'Backups with size, time, status and checksum, plus the schedule and the latest restore' })
  list() {
    return this.backups.list();
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post()
  @ApiOperation({ summary: 'Back up now (the first 20 s run in the request; larger databases finish in the background)' })
  backupNow(@CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.backups.backupNow(p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Get('restores/latest')
  @ApiOperation({ summary: 'State of the most recent restore (poll while it runs)' })
  async latestRestore() {
    return { restore: await this.backups.latestRestore() };
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Get(':id/download')
  @ApiOperation({ summary: 'Super admin: download the .sql.gz file (contains every table — keep it private)' })
  async download(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    superAdmin(p);
    const f = await this.backups.fileFor(id, p, meta);
    return new StreamableFile(createReadStream(f.file), { type: 'application/gzip', disposition: `attachment; filename="${f.fileName}"`, length: f.size });
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':id/restore')
  @HttpCode(202)
  @ApiOperation({ summary: 'Super admin: replace the database contents with this backup (checksum verified, safety backup taken first, one transaction)' })
  async restore(@Param('id') id: string, @Body() dto: RestoreBackupDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    superAdmin(p);
    const { restore } = await this.backups.requestRestore(id, dto.confirmation, p, meta);
    return { restore };
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Delete(':id')
  @ApiOperation({ summary: 'Super admin: delete a backup and its file' })
  remove(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    superAdmin(p);
    return this.backups.remove(id, p, meta);
  }
}
