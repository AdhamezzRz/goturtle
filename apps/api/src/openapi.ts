import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';

/**
 * The OpenAPI document, built once per application and shared by Swagger UI
 * (/api/docs) and everything derived from it (the Postman collection).
 */
let source: INestApplication | null = null;
let cached: OpenAPIObject | null = null;

/** Called by configureApp so the document can be built lazily (also in tests, where Swagger UI is not mounted). */
export function registerOpenApiSource(app: INestApplication) {
  source = app;
  cached = null;
}

export function openApiDocument(): OpenAPIObject | null {
  if (cached) return cached;
  if (!source) return null;
  cached = buildOpenApiDocument(source);
  return cached;
}

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const doc = new DocumentBuilder()
    .setTitle('GoTurtle Logistics API')
    .setDescription(
      [
        'REST API for the GoTurtle last-mile ERP: orders, pickups, dispatch, heroes, cash, finance, tracking and integrations.',
        '',
        '**Brands / integrations** authenticate with an API key: `X-Api-Key: gt_live_…` (create one in the Brand portal → Developers).',
        '**Portals** authenticate with `Authorization: Bearer <accessToken>` from `POST /api/v1/auth/login`.',
        'Money is always an integer number of **piasters** (`…Cents`, 1 EGP = 100). Times are ISO-8601 UTC.',
        'Webhooks are signed: `X-GoTurtle-Signature: t=<unix>,v1=<hex hmac-sha256(secret, t + "." + body)>`.',
        '`POST /api/v1/orders` accepts an `Idempotency-Key` header: a retry with the same key returns the first order.',
        'Website widgets use a **publishable key** (`gt_pk_…`) that is safe in page source — never put an API key in a web page.',
      ].join('\n'),
    )
    .setVersion('1.2')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'X-Api-Key', in: 'header' }, 'apiKey')
    .build();
  return SwaggerModule.createDocument(app, doc);
}
