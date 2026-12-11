import { HttpStatus, Injectable } from '@nestjs/common';
import { and, count, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { brands, integrationConnections, pluginConnections, webhookDeliveries, webhookEndpoints } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import { brandScope, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { config } from '../../config';
import { newWebhookSecret } from '../webhooks/signature';
import { validateWebhookUrl } from '../webhooks/url-guard';
import { MAX_ENDPOINTS_PER_BRAND } from '../webhooks/webhooks.service';
import { PluginPackageService } from './plugin-package.service';
import type { PluginConnectDto, PluginPlatform } from './storefront.dto';

/** What a store plugin is told about: order status changes only (never pickups or settlements). */
export const PLUGIN_WEBHOOK_EVENTS = ['order.status_changed'] as const;
/** Scopes the WooCommerce plugin uses; a key without one of them still connects and is told what is missing. */
export const PLUGIN_SCOPES = ['orders.create', 'orders.read', 'orders.cancel'] as const;

type ConnectionRow = typeof pluginConnections.$inferSelect;
type ApiKeyPrincipal = Extract<Principal, { kind: 'apiKey' }>;

const PLATFORM_LABEL: Record<PluginPlatform, string> = { WOOCOMMERCE: 'GoTurtle for WooCommerce' };

/**
 * Store plugins (GoTurtle for WooCommerce) announce themselves with their API
 * key. Connecting records the site (so the brand portal can show "connected,
 * v1.0.0, last seen …") and maintains ONE signed webhook endpoint for it, so
 * the merchant never copies a signing secret by hand.
 *
 * An API key cannot manage webhooks in general (that stays with the brand
 * owner). This is a narrow exception: the endpoint must live on the plugin's
 * own site, only receives `order.status_changed`, and needs the `orders.read`
 * scope — it reveals nothing the key could not already read.
 */
@Injectable()
export class PluginConnectionsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly packages: PluginPackageService,
  ) {}

  async connect(p: ApiKeyPrincipal, dto: PluginConnectDto, meta: RequestMetaInfo, baseUrl: string) {
    const siteUrl = normalizeSiteUrl(dto.siteUrl);
    const existing = await this.find(p.brandId, dto.platform, siteUrl);
    const fields = {
      apiKeyId: p.apiKeyId,
      pluginVersion: dto.pluginVersion ?? null,
      platformVersion: dto.platformVersion ?? null,
      cmsVersion: dto.cmsVersion ?? null,
      phpVersion: dto.phpVersion ?? null,
      locale: dto.locale ?? null,
      status: 'CONNECTED',
      lastSeenAt: new Date(),
    };
    let id = existing?.id;
    if (existing) await this.db.update(pluginConnections).set(fields).where(eq(pluginConnections.id, existing.id));
    else {
      const [row] = await this.db.insert(pluginConnections).values({ brandId: p.brandId, platform: dto.platform, siteUrl, ...fields }).$returningId();
      id = row.id;
      await this.audit.record(p, { action: 'plugin.connect', entity: 'PluginConnection', entityId: row.id, after: { platform: dto.platform, siteUrl } }, meta);
    }

    const webhook = await this.syncWebhook(p, id!, dto, siteUrl, existing?.webhookEndpointId ?? null, meta);
    const connection = (await this.find(p.brandId, dto.platform, siteUrl))!;
    return this.describe(p, connection, baseUrl, webhook.secret ? { secret: webhook.secret } : {});
  }

  async status(p: ApiKeyPrincipal, platform: PluginPlatform, rawSiteUrl: string, baseUrl: string) {
    const connection = await this.find(p.brandId, platform, normalizeSiteUrl(rawSiteUrl));
    if (!connection || connection.status !== 'CONNECTED') throw notFound('Plugin connection');
    await this.db.update(pluginConnections).set({ lastSeenAt: new Date(), apiKeyId: p.apiKeyId }).where(eq(pluginConnections.id, connection.id));
    return this.describe(p, connection, baseUrl, {});
  }

  /** The plugin was disconnected or uninstalled: stop sending it events. */
  async disconnect(p: ApiKeyPrincipal, platform: PluginPlatform, rawSiteUrl: string, meta: RequestMetaInfo) {
    const connection = await this.find(p.brandId, platform, normalizeSiteUrl(rawSiteUrl));
    if (!connection) return { disconnected: false };
    if (connection.webhookEndpointId) await this.db.delete(webhookEndpoints).where(and(eq(webhookEndpoints.id, connection.webhookEndpointId), eq(webhookEndpoints.brandId, p.brandId)));
    await this.db.update(pluginConnections).set({ status: 'DISCONNECTED', webhookEndpointId: null, webhookError: null }).where(eq(pluginConnections.id, connection.id));
    await this.audit.record(p, { action: 'plugin.disconnect', entity: 'PluginConnection', entityId: connection.id, before: { siteUrl: connection.siteUrl } }, meta);
    return { disconnected: true };
  }

  /** Brand portal / staff: the plugins that connected, with the health of their webhook. */
  async list(p: Principal, brandId?: string) {
    const scope = brandScope(p) ?? brandId ?? null;
    const rows = await this.db
      .select()
      .from(pluginConnections)
      .where(scope ? eq(pluginConnections.brandId, scope) : undefined)
      .orderBy(desc(pluginConnections.lastSeenAt))
      .limit(100);
    const endpointIds = rows.map((r) => r.webhookEndpointId).filter((x): x is string => !!x);
    const endpoints = endpointIds.length
      ? await this.db
          .select({ id: webhookEndpoints.id, url: webhookEndpoints.url, isActive: webhookEndpoints.isActive, failureCount: webhookEndpoints.failureCount })
          .from(webhookEndpoints)
          .where(inArray(webhookEndpoints.id, endpointIds))
      : [];
    const lastOk = endpointIds.length
      ? await this.db
          .select({ endpointId: webhookDeliveries.endpointId, n: count() })
          .from(webhookDeliveries)
          .where(and(inArray(webhookDeliveries.endpointId, endpointIds), eq(webhookDeliveries.status, 'SUCCESS')))
          .groupBy(webhookDeliveries.endpointId)
      : [];
    const byId = new Map(endpoints.map((e) => [e.id, e]));
    const delivered = new Map(lastOk.map((r) => [r.endpointId, Number(r.n)]));
    const latest = this.latestVersion();
    return {
      latestVersion: latest,
      data: rows.map((r) => {
        const endpoint = r.webhookEndpointId ? byId.get(r.webhookEndpointId) ?? null : null;
        return {
          id: r.id,
          platform: r.platform,
          siteUrl: r.siteUrl,
          status: r.status,
          pluginVersion: r.pluginVersion,
          platformVersion: r.platformVersion,
          cmsVersion: r.cmsVersion,
          phpVersion: r.phpVersion,
          locale: r.locale,
          lastSeenAt: r.lastSeenAt,
          createdAt: r.createdAt,
          updateAvailable: !!latest && !!r.pluginVersion && compareVersions(r.pluginVersion, latest) < 0,
          webhook: endpoint ? { ...endpoint, deliveredCount: delivered.get(endpoint.id) ?? 0 } : null,
          webhookError: r.webhookError,
        };
      }),
    };
  }

  // ------------------------------------------------------------------ internals

  private async syncWebhook(
    p: ApiKeyPrincipal,
    connectionId: string,
    dto: PluginConnectDto,
    siteUrl: string,
    endpointId: string | null,
    meta: RequestMetaInfo,
  ): Promise<{ secret: string | null }> {
    const fail = async (code: string, message: string) => {
      await this.db.update(pluginConnections).set({ webhookError: `${code}: ${message}`.slice(0, 300) }).where(eq(pluginConnections.id, connectionId));
      return { secret: null };
    };
    const [current] = endpointId
      ? await this.db.select().from(webhookEndpoints).where(and(eq(webhookEndpoints.id, endpointId), eq(webhookEndpoints.brandId, p.brandId))).limit(1)
      : [];

    if (!dto.webhookUrl) {
      // The plugin asked for no status updates: drop the endpoint we created for it.
      if (current) await this.db.delete(webhookEndpoints).where(eq(webhookEndpoints.id, current.id));
      await this.db.update(pluginConnections).set({ webhookEndpointId: null, webhookError: null }).where(eq(pluginConnections.id, connectionId));
      return { secret: null };
    }
    if (!p.permissions.includes('orders.read')) return fail('SCOPE_MISSING', 'The API key needs the orders.read scope to receive status updates');

    let url: string;
    try {
      url = await validateWebhookUrl(dto.webhookUrl, { production: config.isProd });
    } catch (err) {
      if (err instanceof DomainError) return fail(err.code, err.message);
      throw err;
    }
    if (new URL(url).host.toLowerCase() !== new URL(siteUrl).host.toLowerCase()) {
      return fail('WEBHOOK_HOST_MISMATCH', 'The webhook address must be on the same host as the store');
    }

    const events = [...PLUGIN_WEBHOOK_EVENTS];
    if (current) {
      await this.db
        .update(webhookEndpoints)
        .set({ url, events, isActive: true, ...(current.isActive ? {} : { failureCount: 0 }) })
        .where(eq(webhookEndpoints.id, current.id));
      await this.db.update(pluginConnections).set({ webhookError: null }).where(eq(pluginConnections.id, connectionId));
      return { secret: current.secret };
    }

    const created = await this.db.transaction(async (tx) => {
      await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, p.brandId)).for('update');
      const [{ n }] = await tx.select({ n: count() }).from(webhookEndpoints).where(eq(webhookEndpoints.brandId, p.brandId));
      if (Number(n) >= MAX_ENDPOINTS_PER_BRAND) return null;
      const secret = newWebhookSecret();
      const [row] = await tx
        .insert(webhookEndpoints)
        .values({ brandId: p.brandId, url, events, secret, isActive: true, description: `${PLATFORM_LABEL[dto.platform]} — ${new URL(siteUrl).host}`.slice(0, 300) })
        .$returningId();
      await tx.update(pluginConnections).set({ webhookEndpointId: row.id, webhookError: null }).where(eq(pluginConnections.id, connectionId));
      await this.audit.record(p, { action: 'webhook.create', entity: 'WebhookEndpoint', entityId: row.id, after: { url, events, via: 'plugin' } }, meta, tx);
      return { secret };
    });
    if (!created) return fail('WEBHOOK_LIMIT', `This brand already has ${MAX_ENDPOINTS_PER_BRAND} webhook endpoints — remove one in the Brand portal`);
    return created;
  }

  private async describe(p: ApiKeyPrincipal, c: ConnectionRow, baseUrl: string, extra: { secret?: string }) {
    const [brand] = await this.db.select({ id: brands.id, name: brands.name, code: brands.code, status: brands.status }).from(brands).where(eq(brands.id, c.brandId)).limit(1);
    const [endpoint] = c.webhookEndpointId
      ? await this.db
          .select({ id: webhookEndpoints.id, url: webhookEndpoints.url, events: webhookEndpoints.events, isActive: webhookEndpoints.isActive, secret: webhookEndpoints.secret })
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.id, c.webhookEndpointId))
          .limit(1)
      : [];
    const [fresh] = await this.db.select({ webhookError: pluginConnections.webhookError }).from(pluginConnections).where(eq(pluginConnections.id, c.id)).limit(1);
    const latest = this.latestVersion();
    const warnings: Array<{ code: string; message: string }> = [];
    const host = new URL(c.siteUrl).host.toLowerCase();
    const [serverSide] = await this.db
      .select({ id: integrationConnections.id })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.brandId, c.brandId), eq(integrationConnections.provider, 'WOOCOMMERCE'), eq(integrationConnections.status, 'ACTIVE'), eq(integrationConnections.shopDomain, host)))
      .limit(1);
    if (serverSide) {
      warnings.push({
        code: 'SERVER_CONNECTOR_ACTIVE',
        message: 'This store is also connected through the GoTurtle WooCommerce connector (webhooks). Use one of the two, otherwise orders are created twice.',
      });
    }
    const error = fresh?.webhookError ?? null;
    return {
      connection: { id: c.id, platform: c.platform, siteUrl: c.siteUrl, status: 'CONNECTED', pluginVersion: c.pluginVersion, lastSeenAt: new Date().toISOString() },
      brand: brand ?? null,
      key: { name: p.name, scopes: [...p.permissions], missingScopes: PLUGIN_SCOPES.filter((s) => !p.permissions.includes(s)) },
      webhook: endpoint
        ? { id: endpoint.id, url: endpoint.url, events: endpoint.events, isActive: endpoint.isActive, signatureHeader: 'X-GoTurtle-Signature', ...(extra.secret ? { secret: extra.secret } : {}) }
        : null,
      webhookError: error ? { code: error.split(':')[0], message: error.slice(error.indexOf(':') + 1).trim() } : null,
      plugin: {
        latestVersion: latest,
        updateAvailable: !!latest && !!c.pluginVersion && compareVersions(c.pluginVersion, latest) < 0,
        downloadUrl: `${baseUrl}/api/v1/plugins/woocommerce/download`,
      },
      trackingUrlTemplate: `${baseUrl}/t/{trackingNumber}`,
      warnings,
    };
  }

  private latestVersion(): string | null {
    try {
      return this.packages.info().version;
    } catch {
      return null;
    }
  }

  private async find(brandId: string, platform: string, siteUrl: string): Promise<ConnectionRow | undefined> {
    const [row] = await this.db
      .select()
      .from(pluginConnections)
      .where(and(eq(pluginConnections.brandId, brandId), eq(pluginConnections.platform, platform), eq(pluginConnections.siteUrl, siteUrl)))
      .limit(1);
    return row;
  }
}

/** "https://Shop.example.com/store/" → "https://shop.example.com/store". */
export function normalizeSiteUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new DomainError('INVALID_SITE_URL', 'siteUrl must be the address of the store, e.g. https://shop.example.com', HttpStatus.BAD_REQUEST);
  }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) {
    throw new DomainError('INVALID_SITE_URL', 'siteUrl must be an http(s) address without credentials', HttpStatus.BAD_REQUEST);
  }
  const out = `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
  if (out.length > 191) throw new DomainError('INVALID_SITE_URL', 'siteUrl is too long', HttpStatus.BAD_REQUEST);
  return out;
}

/** Compares dotted versions numerically ("1.10.0" > "1.9.2"); non-numeric parts compare as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.+-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
