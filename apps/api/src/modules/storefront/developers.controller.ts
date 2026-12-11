import { Controller, Get, HttpStatus, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../common/decorators';
import { DomainError } from '../../common/errors';
import { openApiDocument } from '../../openapi';
import { developerReference } from './developer-reference';
import { publicBaseUrl } from './plugins.controller';
import { buildPostmanCollection } from './postman';

/** Public, read-only material for people writing a custom integration. */
@ApiTags('Developers')
@Controller({ path: 'developers', version: '1' })
export class DevelopersController {
  @Public()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('reference')
  @ApiOperation({ summary: 'Webhook events with example payloads, signature rules, idempotency and the error-code table (what the Brand portal guide renders)' })
  reference(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    return developerReference();
  }

  @Public()
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get('postman-collection')
  @ApiOperation({ summary: 'Postman collection (v2.1) for integrators, generated from this OpenAPI document' })
  postman(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const doc = openApiDocument();
    if (!doc) throw new DomainError('DOCS_UNAVAILABLE', 'The API description is not available', HttpStatus.SERVICE_UNAVAILABLE);
    res.setHeader('Content-Disposition', 'attachment; filename="goturtle-api.postman_collection.json"');
    res.setHeader('Cache-Control', 'no-cache');
    return buildPostmanCollection(doc, publicBaseUrl(req));
  }
}
