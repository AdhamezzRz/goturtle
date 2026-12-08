import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export const STATUS_COMPONENTS = ['api', 'database', 'jobs', 'notifications'] as const;
export type StatusComponent = (typeof STATUS_COMPONENTS)[number];
export const INCIDENT_IMPACTS = ['MINOR', 'MAJOR', 'CRITICAL', 'MAINTENANCE'] as const;
export const INCIDENT_STATUSES = ['INVESTIGATING', 'IDENTIFIED', 'MONITORING', 'RESOLVED'] as const;

export class CreateIncidentDto {
  @ApiProperty({ example: 'Tracking pages load slowly' })
  @IsString()
  @MinLength(3)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ example: 'صفحات التتبع بطيئة' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  titleAr?: string;

  @ApiProperty({ enum: INCIDENT_IMPACTS })
  @IsIn(INCIDENT_IMPACTS)
  impact!: (typeof INCIDENT_IMPACTS)[number];

  @ApiProperty({ enum: STATUS_COMPONENTS, isArray: true })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(4)
  @IsIn(STATUS_COMPONENTS, { each: true })
  components!: StatusComponent[];

  @ApiProperty({ example: 'We are looking into slow responses.' })
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  message!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  messageAr?: string;
}

export class IncidentUpdateDto {
  @ApiProperty({ enum: INCIDENT_STATUSES })
  @IsIn(INCIDENT_STATUSES)
  status!: (typeof INCIDENT_STATUSES)[number];

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  message!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  messageAr?: string;
}

export class IncidentsQueryDto extends PageQuery {}
