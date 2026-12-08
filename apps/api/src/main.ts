import 'reflect-metadata';
import { assertValidConfig, config } from './config';
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Logger, ValidationPipe, VersioningType, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { runMigrations } from './db/migrate';

const log = new Logger('GoTurtle');

/** Extra map tile hosts allowed by the CSP (comma separated), when VITE_MAP_TILE_URL points elsewhere. */
const mapTileHosts = (process.env.MAP_TILE_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean);

/** Configures an app instance (shared by main and e2e tests). */
export function configureApp(app: NestExpressApplication) {
  app.set('trust proxy', 1); // Hostinger / any reverse proxy
  app.disable('x-powered-by');

  const strictCsp = helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        // 'wasm-unsafe-eval' lets the bundled barcode reader (ZXing WebAssembly) compile; it does not allow JS eval.
        'script-src': ["'self'", "'wasm-unsafe-eval'"],
        'img-src': ["'self'", 'data:', 'blob:', 'https://server.arcgisonline.com', 'https://*.arcgisonline.com', ...mapTileHosts],
        'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        'font-src': ["'self'", 'data:', 'https://fonts.gstatic.com'],
        'connect-src': ["'self'"],
        'worker-src': ["'self'", 'blob:'],
        'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  });
  const docsCsp = helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false });
  app.use((req: Request, res: Response, next: NextFunction) => (req.path.startsWith('/api/docs') ? docsCsp : strictCsp)(req, res, next));
  app.use(compression());
  app.use(express.json({ limit: '5mb', verify: (req, _res, buf) => ((req as Request & { rawBody?: Buffer }).rawBody = buf) }));
  app.use(express.urlencoded({ extended: true, limit: '5mb' }));

  const origins = config.corsOrigins.length ? config.corsOrigins : config.isProd ? [] : ['http://localhost:5173', 'http://127.0.0.1:5173'];
  if (origins.length) app.enableCors({ origin: origins, credentials: true });

  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.enableShutdownHooks();
}

function setupSwagger(app: INestApplication) {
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
      ].join('\n'),
    )
    .setVersion('1.2')
    .addBearerAuth()
    .addApiKey({ type: 'apiKey', name: 'X-Api-Key', in: 'header' }, 'apiKey')
    .build();
  const document = SwaggerModule.createDocument(app, doc);
  SwaggerModule.setup('api/docs', app, document, { jsonDocumentUrl: 'api/docs/openapi.json', customSiteTitle: 'GoTurtle API' });
}

/** Serves the built portals (apps/web/dist) and falls back to index.html for client-side routes. */
function serveWeb(app: NestExpressApplication) {
  const candidates = [config.webDistDir, resolve(__dirname, '..', '..', 'web', 'dist'), resolve(process.cwd(), 'apps', 'web', 'dist')].filter(Boolean);
  const dist = candidates.find((d) => existsSync(join(d, 'index.html')));
  if (!dist) {
    log.warn('Web build not found (apps/web/dist) — only the API is served. Run `npm run build` at the repo root.');
    return;
  }
  // A missing hashed asset is a 404 (never the HTML shell — browsers would reject it as script/style).
  app.use('/assets', express.static(join(dist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  app.use('/assets', (_req: Request, res: Response) => res.status(404).type('text/plain').send('Not found'));
  // redirect:false — a public folder must never turn a portal route (/brand, /hero …) into a /dir/ redirect.
  app.use(express.static(dist, { index: false, redirect: false, maxAge: '1h' }));
  // Social previews (WhatsApp, Facebook, X) need absolute image URLs: rewrite them once with APP_URL.
  const base = config.appUrl.replace(/\/+$/, '');
  const indexPath = join(dist, 'index.html');
  let cached: { mtimeMs: number; html: string } | null = null;
  const indexHtml = () => {
    const { mtimeMs } = statSync(indexPath);
    if (!cached || cached.mtimeMs !== mtimeMs) {
      const html = readFileSync(indexPath, 'utf8')
        .replace(/(property="og:image"|name="twitter:image") content="\//g, `$1 content="${base}/`)
        .replace('<meta property="og:type"', `<meta property="og:url" content="${base}/" />\n    <meta property="og:type"`);
      cached = { mtimeMs, html };
    }
    return cached.html;
  };
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' || req.path.startsWith('/api') || !req.accepts('html')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(indexHtml());
  });
  log.log(`Serving portals from ${dist}`);
}

/**
 * Starts the API + portals. Throws on any startup problem (bad config, database
 * unreachable, migration failure) so the caller can report it — see server.js.
 */
export async function start(): Promise<NestExpressApplication> {
  assertValidConfig();
  if (config.dbAutoMigrate) {
    log.log('Applying database migrations…');
    const applied = await runMigrations(config.databaseUrl);
    log.log(applied.length ? `Applied ${applied.length} migration(s): ${applied.join(', ')}` : 'Database schema is up to date');
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false, bufferLogs: false });
  configureApp(app);
  setupSwagger(app);
  serveWeb(app);
  if (typeof config.port === 'string' && existsSync(config.port) && statSync(config.port).isSocket()) {
    unlinkSync(config.port); // stale socket left by a previous process
  }
  try {
    // No host argument: listen on all interfaces (IPv4 + IPv6) or on a socket path.
    await app.listen(config.port);
  } catch (err) {
    await app.close().catch(() => undefined);
    throw err;
  }
  log.log(`🐢 GoTurtle is running on ${typeof config.port === 'number' ? `port ${config.port}` : config.port} (${config.nodeEnv}) — API docs at /api/docs`);
  return app;
}

// `node apps/api/dist/main.js` (local dev). In production the entry point is the
// repo-root server.js, which calls start() and handles failures.
if (require.main === module) {
  start().catch((err) => {
    log.error('Failed to start', err instanceof Error ? err.stack : String(err));
    process.exit(1);
  });
}
