import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { PageQuery } from '../../common/pagination';
import { TASK_PHASES, TASK_STATUSES, type TaskPhase, type TaskStatus } from './tasks';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class ListStudiesQuery extends PageQuery {}

/** Multipart fields sent with the file (all optional). */
export class CreateStudyDto {
  @ApiPropertyOptional({ example: 'Store X — Aug–Dec 2026' }) @IsOptional() @IsString() @MaxLength(160) name?: string;
  @ApiPropertyOptional({ default: 200, description: 'A day with at least this many orders is a campaign day' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(100_000) campaignDayMin?: number;
  @ApiPropertyOptional({ default: 25, description: 'Drops one hero makes a day, for sizing' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(200) dropsPerHero?: number;
}

export class RenameStudyDto {
  @ApiProperty({ example: 'Store X — launch study' }) @IsString() @MinLength(2) @MaxLength(160) name!: string;
}

export class UpdateTaskDto {
  @ApiPropertyOptional({ enum: TASK_STATUSES }) @IsOptional() @IsIn(TASK_STATUSES) status?: TaskStatus;
  @ApiPropertyOptional({ example: 'DISPATCHER', nullable: true, description: 'Who owns it (a staff role or a free label)' })
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(40) ownerRole?: string | null;
  @ApiPropertyOptional({ example: '2026-12-15', nullable: true })
  @IsOptional() @ValidateIf((_, v) => v !== null) @Matches(DAY, { message: 'dueDate must be YYYY-MM-DD' }) dueDate?: string | null;
}

export class CreateTaskDto {
  @ApiProperty({ enum: TASK_PHASES }) @IsIn(TASK_PHASES) phase!: TaskPhase;
  @ApiProperty({ example: 'Call the store about the campaign calendar' }) @IsString() @MinLength(2) @MaxLength(200) title!: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) detail?: string;
  @ApiPropertyOptional({ example: 'OPS_MANAGER' }) @IsOptional() @IsString() @MaxLength(40) ownerRole?: string;
  @ApiPropertyOptional({ example: '2026-12-20' }) @IsOptional() @Matches(DAY, { message: 'dueDate must be YYYY-MM-DD' }) dueDate?: string;
}
