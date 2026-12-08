import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

/** The session id (`sid`) of the access token that made the request, or null for older tokens. */
export const CurrentSessionId = createParamDecorator((_: unknown, ctx: ExecutionContext): string | null => {
  return (ctx.switchToHttp().getRequest() as { sessionId?: string }).sessionId ?? null;
});

export class ChallengeDto {
  @ApiProperty({ description: 'challengeToken returned by POST /auth/login' })
  @IsString()
  @MaxLength(1000)
  challengeToken!: string;
}

export class ChallengeCodeDto extends ChallengeDto {
  @ApiProperty({ example: '123456', description: '6-digit authenticator code, or a recovery code' })
  @IsString()
  @Length(6, 20)
  code!: string;
}

export class CodeDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Length(6, 20)
  code!: string;
}

export class PasswordCodeDto extends CodeDto {
  @ApiProperty()
  @IsString()
  @MaxLength(128)
  password!: string;
}

export class AdminSessionsQueryDto extends PageQuery {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  userId?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeEnded?: boolean;
}

export class ErrorEventsQueryDto extends PageQuery {
  @ApiPropertyOptional({ enum: ['OPEN', 'RESOLVED', 'IGNORED'] })
  @IsOptional()
  @IsIn(['OPEN', 'RESOLVED', 'IGNORED'])
  status?: 'OPEN' | 'RESOLVED' | 'IGNORED';

  @ApiPropertyOptional({ enum: ['HTTP', 'JOB'] })
  @IsOptional()
  @IsIn(['HTTP', 'JOB'])
  kind?: 'HTTP' | 'JOB';
}

export class ErrorStatusDto {
  @ApiProperty({ enum: ['OPEN', 'RESOLVED', 'IGNORED'] })
  @IsIn(['OPEN', 'RESOLVED', 'IGNORED'])
  status!: 'OPEN' | 'RESOLVED' | 'IGNORED';

  @ApiPropertyOptional({ description: 'What was done about it' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
