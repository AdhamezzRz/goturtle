import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, count, desc, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { brandLocations, brands, integrationConnections, integrationEvents, orders } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { encryptJson, randomToken } from '../../common/crypto';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { integrationActor } from '../../common/actor';
import { brandScope, isStaff, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { config } from '../../config';
import { ORDER_INTAKE, type CreateOrderInput, type OrderIntake } from '../orders/orders.contract';
import { NotificationsService } from '../notifications/notifications.service';
import { fetchWithTimeout, snippet } from '../notifications/providers/http';
import { validateWebhookUrl } from '../webhooks/url-guard';
import { isBrandOwner } from '../users/access';
import {
  MappingError, SYNC_ACTIONS, SYNC_EVENTS, capabilitiesOf, importRuleViolation, isValidSyncAction, mapShopifyOrder, mapWooOrder, newConnectionSyncBack,
  normalizeShopifyDomain, normalizeWooDomain, shopifyFacts, verifyBase64Hmac, withDefaultSettings, wooFacts,
  type ConnectorCredentials, type ConnectorSettings, type ShopifyOrder, type StoreOrderFacts, type WooOrder,
} from './connectors';
import {
  MARKETPLACE_META, classifyMarketplace, isMarketplace, mapMarketplaceOrder, marketplaceExternalId, marketplaceFacts, normalizeStoreRef, probeRequest, probeStoreName, verifyMarketplace,
  type MarketplaceProvider,
} from './marketplaces';
import type { ConnectorProvider, CreateIntegrationDto, IntegrationSettingsDto, IntegrationsQueryDto, UpdateIntegrationDto } from './integrations.dto';
import { IntegrationEventsService, presentEvent, type ConnectionHealth, type EventOrigin, type EventRow, type RecordEventInput } from './integration-events.service';
import { SHOPIFY_API_VERSION, StoreClientsService, storeLabel, type ConnectionRow } from './store-clients.service';
import { StoreWebhooksService, webhookUrlOf } from './store-webhooks.service';

export { SHOPIFY_API_VERSION };
export type { ConnectionRow };

export interface InboundResult {
  ok: boolean;
  action: 'created' | 'duplicate' | 'cancelled' | 'not_cancelled' | 'ignored' | 'rejected' | 'ping';
  trackingNumber?: string;
  reason?: string;
}

type RawHeaders = Record<string, string | string[] | undefined>;

/**
 * What is kept of an inbound store event so it can be processed again:
 * the event headers that matter (never signatures or credentials) and the body.
 */
export interface StoredInbound {
  headers: Record<string, string>;
  body: unknown;
}

/** Where an order handed to importMappedOrder came from, and what to keep of it in the event log. */
export interface ImportContext {
  /** WEBHOOK (default), IMPORT (on-demand pull), RECONCILE (periodic pull) or REPLAY. */
  origin?: EventOrigin;
  /** The store's event name, e.g. `orders/create`. */
  topic?: string | null;
  /** The raw store event; stored (redacted, size-capped) when the order is not imported, so it can be replayed. */
  payload?: Record<string, unknown> | null;
  /** The store's own status / paid flag, checked against the connection's import rules. */
  facts?: StoreOrderFacts | null;
  /** The event being replayed. */
  replayOfId?: string | null;
  /** Do not log orders that already exist (bulk pulls would repeat every order on every run). */
  quietDuplicates?: boolean;
}

/** A store event reduced to what the import path needs. */
interface Classified {
  kind: 'create' | 'cancel' | 'ignore';
  topic: string;
  externalId: string;
  reference: string | null;
  reason?: string;
  map?: () => CreateOrderInput;
  facts?: StoreOrderFacts | null;
}

export type ReplayHandler = (connection: ConnectionRow, stored: StoredInbound, ctx: { origin: EventOrigin; replayOfId: string | null }) => Promise<InboundResult>;

/** Event headers worth keeping with a stored payload. Signatures and credentials are never stored. */
const KEPT_HEADERS = [
  'x-shopify-topic', 'x-shopify-webhook-id', 'x-shopify-triggered-at', 'x-shopify-api-version',
  'x-wc-webhook-topic', 'x-wc-webhook-event', 'x-wc-webhook-resource', 'x-wc-webhook-id', 'x-wc-webhook-delivery-id',
  'x-youcan-topic', 'x-youcan-event', 'x-youcan-delivery-id',
];

export function keptHeaders(headers: RawHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of KEPT_HEADERS) {
    const v = header(headers, name);
    if (v) out[name] = v.slice(0, 200);
  }
  return out;
}

/**
 * E-commerce connectors (Shopify, WooCommerce, EasyOrders, Zid, Salla,
 * YouCan): connection management and signed inbound order webhooks →
 * ORDER_INTAKE. Every inbound event is written to the connection's event log
 * (integration_events) and the ones that did not become a shipment can be
 * replayed. Credentials are stored encrypted (AES-256-GCM) and never returned.
 *
 * Outbound status sync lives in StoreSyncService, pulls in StoreImportService,
 * webhook registration in StoreWebhooksService.
 */
@Injectable()
export class IntegrationsService {
  private readonly log = new Logger('Integrations');
  private readonly replayHandlers = new Map<string, ReplayHandler>();

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly moduleRef: ModuleRef,
    private readonly notifications: NotificationsService,
    private readonly events: IntegrationEventsService,
    private readonly clients: StoreClientsService,
    private readonly webhooks: StoreWebhooksService,
  ) {}

  /** Resolved lazily: the Orders module provides it (and tests override it). */
  private intake(): OrderIntake {
    try {
      return this.moduleRef.get<OrderIntake>(ORDER_INTAKE, { strict: false });
    } catch {
      throw new DomainError('ORDER_INTAKE_UNAVAILABLE', 'Order creation is not available right now', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  // ------------------------------------------------------------- management

  async list(p: Principal, q: IntegrationsQueryDto) {
    const scope = brandScope(p);
    const conds: SQL[] = [];
    if (scope) conds.push(eq(integrationConnections.brandId, scope));
    else if (q.brandId) conds.push(eq(integrationConnections.brandId, q.brandId));
    if (q.provider) conds.push(eq(integrationConnections.provider, q.provider));
    if (q.status) conds.push(eq(integrationConnections.status, q.status));
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({ c: integrationConnections, brandName: brands.name })
        .from(integrationConnections)
        .innerJoin(brands, eq(brands.id, integrationConnections.brandId))
        .where(where)
        .orderBy(desc(integrationConnections.createdAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(integrationConnections).where(where),
    ]);
    const health = await this.events.health(rows.map((r) => r.c.id));
    return paginate(rows.map((r) => ({ ...this.present(r.c, false, health.get(r.c.id)), brandName: r.brandName })), Number(n), q);
  }

  async get(p: Principal, id: string) {
    const c = await this.load(p, id);
    return this.presentWithHealth(c, !isStaff(p) && isBrandOwner(p));
  }

  async create(brandId: string, dto: CreateIntegrationDto, actor: Principal, meta: RequestMetaInfo) {
    const shopDomain = await this.domain(dto.provider, dto.shopDomain);
    // New connections get everything the platform supports switched on; rows saved before these settings existed keep their old behaviour.
    const fresh: ConnectorSettings = { ...withDefaultSettings(null, dto.provider), syncBack: newConnectionSyncBack(dto.provider), reconcile: capabilitiesOf(dto.provider).importOrders };
    const settings = await this.settings(brandId, dto.provider, dto.settings, fresh);
    const credentials = cleanCredentials(dto.credentials ?? {});
    const [existing] = await this.db
      .select({ id: integrationConnections.id })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.brandId, brandId), eq(integrationConnections.provider, dto.provider), eq(integrationConnections.shopDomain, shopDomain)))
      .limit(1);
    if (existing) throw new DomainError('INTEGRATION_EXISTS', 'This store is already connected', HttpStatus.CONFLICT);
    const [row] = await this.db
      .insert(integrationConnections)
      .values({
        brandId, provider: dto.provider, shopDomain, settings: settings as unknown as Record<string, unknown>,
        credentials: Object.keys(credentials).length ? encryptJson(credentials) : null, inboundSecret: `gtin_${randomToken(24)}`, status: 'ACTIVE',
      })
      .$returningId();
    await this.audit.record(actor, { action: 'integration.create', entity: 'IntegrationConnection', entityId: row.id, after: { provider: dto.provider, shopDomain, settings } }, meta);
    return this.presentWithHealth(await this.loadRaw(row.id), true);
  }

  async update(p: Principal, id: string, dto: UpdateIntegrationDto, meta: RequestMetaInfo) {
    const before = await this.load(p, id);
    const patch: Partial<typeof integrationConnections.$inferInsert> = {};
    if (dto.shopDomain !== undefined) patch.shopDomain = await this.domain(before.provider as ConnectorProvider, dto.shopDomain);
    if (dto.settings !== undefined) {
      patch.settings = (await this.settings(before.brandId, before.provider, dto.settings, withDefaultSettings(before.settings, before.provider))) as unknown as Record<string, unknown>;
    }
    if (dto.credentials !== undefined) {
      const current = this.clients.credentials(before);
      // Only the fields that were sent: the DTO instance carries every other field as `undefined`, which must not wipe stored values.
      const sent = Object.fromEntries(Object.entries(dto.credentials).filter(([, v]) => v !== undefined)) as ConnectorCredentials;
      const merged = cleanCredentials({ ...current, ...sent });
      // A cached Shopify token belongs to the app credentials it was issued for.
      if (merged.clientId !== current.clientId || merged.clientSecret !== current.clientSecret) {
        delete merged.accessTokenExpiresAt;
        if (current.accessTokenExpiresAt && sent.accessToken === undefined) delete merged.accessToken;
      } else if (sent.accessToken !== undefined) {
        delete merged.accessTokenExpiresAt;
      }
      patch.credentials = Object.keys(merged).length ? encryptJson(merged) : null;
    }
    if (dto.status !== undefined) {
      patch.status = dto.status;
      if (dto.status === 'ACTIVE') patch.lastError = null;
    }
    if (Object.keys(patch).length) await this.db.update(integrationConnections).set(patch).where(eq(integrationConnections.id, id));
    await this.audit.record(p, { action: 'integration.update', entity: 'IntegrationConnection', entityId: id, before: this.present(before, false), after: { ...patch, credentials: dto.credentials ? '[updated]' : undefined } }, meta);
    return this.presentWithHealth(await this.loadRaw(id), isBrandOwner(p));
  }

  async remove(p: Principal, id: string, meta: RequestMetaInfo) {
    const before = await this.load(p, id);
    // Webhooks GoTurtle registered in the store would keep firing at a dead address.
    const registered = this.webhooks.summary(before).topics.some((t) => t.registered);
    const cleanup = registered ? await this.webhooks.unregister(before, { bestEffort: true }).catch(() => null) : null;
    await this.db.delete(integrationConnections).where(eq(integrationConnections.id, id));
    await this.audit.record(p, { action: 'integration.delete', entity: 'IntegrationConnection', entityId: id, before: this.present(before, false) }, meta);
    return { deleted: true, ...(registered ? { webhooksRemoved: !!cleanup && !cleanup.problem } : {}) };
  }

  async rotateInboundSecret(p: Principal, id: string, meta: RequestMetaInfo) {
    const before = await this.load(p, id);
    const inboundSecret = `gtin_${randomToken(24)}`;
    await this.db.update(integrationConnections).set({ inboundSecret }).where(eq(integrationConnections.id, id));
    await this.audit.record(p, { action: 'integration.rotate_secret', entity: 'IntegrationConnection', entityId: id }, meta);
    // WooCommerce webhooks we registered carry the old secret: replace them so deliveries keep verifying.
    let webhooksUpdated: boolean | undefined;
    if (before.provider === 'WOOCOMMERCE' && this.webhooks.summary(before).topics.some((t) => t.registered)) {
      webhooksUpdated = await this.webhooks.register({ ...before, inboundSecret }).then(() => true, () => false);
    }
    return { id, inboundSecret, ...(webhooksUpdated === undefined ? {} : { webhooksUpdated }) };
  }

  /** Calls the store API with the stored credentials. Updates status/lastError. */
  async test(p: Principal, id: string) {
    const c = await this.load(p, id);
    const creds = this.clients.credentials(c);
    let result: { ok: boolean; message: string; details?: Record<string, unknown> };
    try {
      result = isMarketplace(c.provider) ? await this.testMarketplace(c.provider, creds) : c.provider === 'SHOPIFY' ? await this.testShopify(c, creds) : await this.testWoo(c, creds);
    } catch (err) {
      result = { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    await this.db
      .update(integrationConnections)
      .set(result.ok ? { lastError: null, ...(c.status === 'ERROR' ? { status: 'ACTIVE' as const } : {}) } : { lastError: result.message.slice(0, 1000), status: c.status === 'PAUSED' ? 'PAUSED' : 'ERROR' })
      .where(eq(integrationConnections.id, id));
    return result;
  }

  private async testShopify(c: ConnectionRow, creds: ConnectorCredentials) {
    if (!creds.accessToken && !(creds.clientId && creds.clientSecret)) return { ok: false, message: 'Add the Shopify Admin API access token first' };
    const token = await this.clients.shopifyToken(c);
    const res = await fetchWithTimeout(`https://${c.shopDomain}/admin/api/${SHOPIFY_API_VERSION}/shop.json`, { headers: { 'X-Shopify-Access-Token': token, Accept: 'application/json' } });
    if (!res.ok) return { ok: false, message: `Shopify answered ${res.status}: ${snippet(res.text, 200)}` };
    const shop = (res.json as { shop?: { name?: string; domain?: string; currency?: string } } | null)?.shop ?? {};
    const warning = shop.currency && shop.currency !== 'EGP' ? ` Store currency is ${shop.currency}; only EGP orders can be imported.` : '';
    return { ok: true, message: `Connected to ${shop.name ?? c.shopDomain}.${warning}`, details: { name: shop.name, domain: shop.domain, currency: shop.currency } };
  }

  private async testWoo(c: ConnectionRow, creds: ConnectorCredentials) {
    if (!creds.consumerKey || !creds.consumerSecret) return { ok: false, message: 'Add the WooCommerce consumer key and secret first' };
    const base = await validateWebhookUrl(`https://${c.shopDomain}`, { production: config.isProd });
    const res = await fetchWithTimeout(`${base.replace(/\/$/, '')}/wp-json/wc/v3/data/currencies/current`, {
      headers: { Authorization: `Basic ${Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString('base64')}`, Accept: 'application/json' },
    });
    if (!res.ok) return { ok: false, message: `WooCommerce answered ${res.status}: ${snippet(res.text, 200)}` };
    const code = (res.json as { code?: string } | null)?.code;
    const warning = code && code !== 'EGP' ? ` Store currency is ${code}; only EGP orders can be imported.` : '';
    return { ok: true, message: `Connected to ${c.shopDomain}.${warning}`, details: { currency: code } };
  }

  private async testMarketplace(provider: MarketplaceProvider, creds: ConnectorCredentials) {
    const probe = probeRequest(provider, creds);
    if (probe.missing) return { ok: false, message: probe.missing };
    const label = MARKETPLACE_META[provider].label;
    const res = await fetchWithTimeout(probe.url, { headers: probe.headers });
    if (!res.ok) return { ok: false, message: `${label} answered ${res.status}: ${snippet(res.text, 200)}` };
    const name = probeStoreName(provider, res.json);
    return { ok: true, message: `Connected to ${label}${name ? ` (${name})` : ''}.`, details: name ? { name } : undefined };
  }

  // ------------------------------------------------------------- inbound

  /**
   * EasyOrders / Zid / Salla / YouCan order webhooks. Same contract as the
   * Shopify receiver: 401 bad signature, 404 unknown connection, 200 otherwise.
   */
  async inboundMarketplace(
    provider: MarketplaceProvider,
    connectionId: string,
    req: { headers: RawHeaders; rawBody: Buffer | undefined; body: unknown; token?: string | null },
  ): Promise<InboundResult> {
    const c = await this.inboundConnection(connectionId, provider);
    if (!verifyMarketplace(provider, req, this.clients.credentials(c), c.inboundSecret)) return this.badSignature(c);
    return this.process(c, { headers: keptHeaders(req.headers), body: req.body }, { origin: 'WEBHOOK', replayOfId: null });
  }

  async inboundShopify(connectionId: string, headers: RawHeaders, rawBody: Buffer | undefined, body: unknown): Promise<InboundResult> {
    const c = await this.inboundConnection(connectionId, 'SHOPIFY');
    const creds = this.clients.credentials(c);
    // Webhooks created in the Shopify admin are signed with the store's key; those created through the API with the app's client secret.
    if (!verifyBase64Hmac(rawBody, header(headers, 'x-shopify-hmac-sha256'), [creds.webhookSecret, creds.clientSecret, c.inboundSecret])) return this.badSignature(c);
    return this.process(c, { headers: keptHeaders(headers), body }, { origin: 'WEBHOOK', replayOfId: null });
  }

  async inboundWoo(connectionId: string, headers: RawHeaders, rawBody: Buffer | undefined, body: unknown): Promise<InboundResult> {
    const c = await this.inboundConnection(connectionId, 'WOOCOMMERCE');
    const signature = header(headers, 'x-wc-webhook-signature');
    // WooCommerce sends an unsigned form-encoded `webhook_id=…` ping when the webhook is saved.
    if (!signature && body && typeof body === 'object' && 'webhook_id' in body && !('id' in body)) return { ok: true, action: 'ping' };
    const creds = this.clients.credentials(c);
    if (!verifyBase64Hmac(rawBody, signature, [creds.webhookSecret, c.inboundSecret])) return this.badSignature(c);
    return this.process(c, { headers: keptHeaders(headers), body }, { origin: 'WEBHOOK', replayOfId: null });
  }

  /** Logs the failed check (without the unverified payload) and answers 401 so the store retries once the secret is fixed. */
  private async badSignature(c: ConnectionRow): Promise<never> {
    await this.events.record({
      connection: c, direction: 'INBOUND', kind: 'signature', outcome: 'REJECTED', coalesce: true,
      reason: `The webhook signature did not match. Check that the secret saved in ${storeLabel(c.provider)} is the one shown for this connection.`,
    });
    throw new DomainError('INVALID_SIGNATURE', 'Webhook signature is invalid', HttpStatus.UNAUTHORIZED);
  }

  /**
   * Lets another module process stored events of its own provider when they
   * are replayed (the built-in platforms are handled here).
   */
  registerReplayHandler(provider: string, handler: ReplayHandler) {
    this.replayHandlers.set(provider, handler);
  }

  /** One verified store event (live, pulled or replayed) → the import path, with an event-log entry whatever happens. */
  async process(c: ConnectionRow, stored: StoredInbound, ctx: { origin: EventOrigin; replayOfId: string | null; quietDuplicates?: boolean }): Promise<InboundResult> {
    const settings = withDefaultSettings(c.settings, c.provider);
    // A webhook that passed the signature check proves the secret is right again: earlier signature failures are settled.
    if (ctx.origin === 'WEBHOOK') await this.resolveSignatureProblems(c.id);
    let ev: Classified;
    if (c.provider === 'SHOPIFY') ev = this.classifyShopify(c, stored, settings);
    else if (c.provider === 'WOOCOMMERCE') ev = this.classifyWoo(c, stored, settings);
    else if (isMarketplace(c.provider)) ev = this.classifyMarketplaceEvent(c, c.provider, stored, settings);
    else {
      const handler = this.replayHandlers.get(c.provider);
      if (!handler) return { ok: false, action: 'ignored', reason: `Events of ${c.provider} connections cannot be processed here` };
      return handler(c, stored, { origin: ctx.origin, replayOfId: ctx.replayOfId });
    }
    // Someone asked for this event explicitly (replay, import now): a pause or "automatic creation off" does not apply.
    const manual = ctx.origin === 'REPLAY' || ctx.origin === 'IMPORT';
    const base = { connection: c, direction: 'INBOUND' as const, topic: ev.topic || null, origin: ctx.origin, externalId: ev.externalId || null, reference: ev.reference, replayOfId: ctx.replayOfId };
    const payload = stored as unknown as Record<string, unknown>;
    if (ev.kind === 'ignore') {
      await this.events.record({ ...base, kind: 'event', outcome: 'SKIPPED', reason: ev.reason ?? 'Nothing to do for this event', coalesce: true });
      return { ok: true, action: 'ignored', reason: ev.reason };
    }
    const kind = ev.kind === 'cancel' ? 'order.cancel' : 'order.create';
    if (c.status === 'PAUSED' && !manual) {
      await this.events.record({ ...base, kind, outcome: 'SKIPPED', reason: 'Connection is paused', payload, replayable: true, coalesce: true });
      return { ok: true, action: 'ignored', reason: 'Connection is paused' };
    }
    if (ev.kind === 'cancel') return this.cancelOrder(c, ev.externalId, ev.reference, { origin: ctx.origin, topic: ev.topic, payload, replayOfId: ctx.replayOfId });
    if (!settings.autoCreate && !manual) {
      await this.events.record({ ...base, kind, outcome: 'SKIPPED', reason: 'Automatic order creation is off', payload, replayable: true, coalesce: true });
      return { ok: true, action: 'ignored', reason: 'Automatic order creation is off' };
    }
    return this.importMappedOrder(c, ev.externalId, ev.map!, ev.reference, { origin: ctx.origin, topic: ev.topic, payload, facts: ev.facts, replayOfId: ctx.replayOfId, quietDuplicates: ctx.quietDuplicates });
  }

  private classifyShopify(c: ConnectionRow, stored: StoredInbound, settings: ConnectorSettings): Classified {
    const topic = stored.headers['x-shopify-topic'] ?? '';
    const order = (stored.body ?? {}) as ShopifyOrder;
    const externalId = String(order.id ?? '');
    const reference = order.name ?? null;
    if (topic === 'orders/create' || topic === 'orders/paid') {
      return { kind: 'create', topic, externalId, reference, facts: shopifyFacts(order), map: () => mapShopifyOrder(order, { brandId: c.brandId, connectionId: c.id, shopDomain: c.shopDomain, settings }) };
    }
    if (topic === 'orders/cancelled') return { kind: 'cancel', topic, externalId, reference };
    return { kind: 'ignore', topic, externalId, reference, reason: `Topic ${topic || '(none)'} is not handled` };
  }

  private classifyWoo(c: ConnectionRow, stored: StoredInbound, settings: ConnectorSettings): Classified {
    const topic = stored.headers['x-wc-webhook-topic'] ?? '';
    const order = (stored.body ?? {}) as WooOrder;
    const externalId = String(order.id ?? '');
    const reference = order.number ? `#${order.number}` : null;
    const status = order.status ?? '';
    const wanted = settings.importRules.statuses;
    if (status === 'cancelled' && (topic === 'order.updated' || topic === 'order.created')) return { kind: 'cancel', topic, externalId, reference };
    // Without a status rule: new orders, plus updates that move an order to processing / on hold (e.g. once it is paid).
    if (topic === 'order.created' || (topic === 'order.updated' && (wanted.length ? wanted : ['processing', 'on-hold']).includes(status))) {
      if (!wanted.length && ['failed', 'pending', 'draft', 'checkout-draft', 'refunded'].includes(status) && order.payment_method !== 'cod') {
        return { kind: 'ignore', topic, externalId, reference, reason: `Order status ${status} is not ready to ship` };
      }
      return { kind: 'create', topic, externalId, reference, facts: wooFacts(order), map: () => mapWooOrder(order, { brandId: c.brandId, connectionId: c.id, shopDomain: c.shopDomain, settings }) };
    }
    return { kind: 'ignore', topic, externalId, reference, reason: topic === 'order.updated' ? `Order update (status ${status || 'unknown'}) needs no action` : `Topic ${topic || '(none)'} is not handled` };
  }

  private classifyMarketplaceEvent(c: ConnectionRow, provider: MarketplaceProvider, stored: StoredInbound, settings: ConnectorSettings): Classified {
    const event = classifyMarketplace(provider, stored.body, stored.headers);
    const reference = event.reference ? `${MARKETPLACE_META[provider].refPrefix}-${event.reference}` : null;
    const body = (stored.body ?? {}) as Record<string, unknown>;
    const topic = String(stored.headers['x-youcan-topic'] ?? body.event ?? body.event_name ?? body.event_type ?? body.type ?? '').slice(0, 120);
    if (event.kind === 'ignore') return { kind: 'ignore', topic, externalId: event.externalId ? marketplaceExternalId(provider, event.externalId) : '', reference, reason: event.reason };
    const externalId = marketplaceExternalId(provider, event.externalId);
    if (event.kind === 'cancel') return { kind: 'cancel', topic, externalId, reference };
    return {
      kind: 'create', topic, externalId, reference, facts: marketplaceFacts(provider, event.order),
      map: () => mapMarketplaceOrder(provider, event.order, { brandId: c.brandId, connectionId: c.id, shopDomain: c.shopDomain, settings }),
    };
  }

  /**
   * Imports one mapped store order for a connection and logs the event.
   *
   * Idempotent: an order that already exists (same external id or store
   * reference) is reported as a duplicate. Applies the connection's import
   * rules, turns mapping / business-rule refusals into a logged rejection
   * (the store still gets a 200), and keeps the connection's status in step
   * with the log. `mapFn` may throw MappingError.
   */
  async importMappedOrder(connection: ConnectionRow, externalId: string, mapFn: () => CreateOrderInput, reference: string | null, ctx: ImportContext = {}): Promise<InboundResult> {
    const c = connection;
    const origin = ctx.origin ?? 'WEBHOOK';
    const base = { connection: c, direction: 'INBOUND' as const, kind: 'order.create', topic: ctx.topic ?? null, origin, externalId: externalId || null, reference, replayOfId: ctx.replayOfId ?? null };
    const keep = { payload: ctx.payload ?? null, replayable: true };
    const duplicate = async (o: { id: string; trackingNumber: string } | null): Promise<InboundResult> => {
      if (!ctx.quietDuplicates) await this.events.record({ ...base, outcome: 'DUPLICATE', orderId: o?.id ?? null, trackingNumber: o?.trackingNumber ?? null, reason: 'This order was already imported', coalesce: true });
      if (externalId) await this.resolveEarlier(c.id, externalId);
      return { ok: true, action: 'duplicate', trackingNumber: o?.trackingNumber };
    };

    const existing = externalId ? await this.findImported(c.brandId, externalId, reference) : null;
    if (existing) return duplicate(existing);
    let input: CreateOrderInput;
    try {
      input = mapFn();
    } catch (err) {
      if (err instanceof MappingError) return this.reject(c, reference ?? externalId, `${err.code}: ${err.message}`, 'rejected', { ...base, ...keep });
      throw err;
    }
    const violation = importRuleViolation(withDefaultSettings(c.settings, c.provider).importRules, ctx.facts, input.paymentMethod as 'COD' | 'PREPAID' | undefined);
    if (violation) {
      await this.events.record({ ...base, ...keep, outcome: 'SKIPPED', reason: violation, coalesce: true });
      return { ok: true, action: 'ignored', reason: violation };
    }
    try {
      const created = await this.intake().create(input, integrationActor(c.brandId, c.provider));
      await this.markHealthy(c);
      await this.events.record({ ...base, outcome: 'CREATED', orderId: created.id, trackingNumber: created.trackingNumber });
      if (externalId) await this.resolveEarlier(c.id, externalId);
      return { ok: true, action: 'created', trackingNumber: created.trackingNumber };
    } catch (err) {
      if (isDuplicateError(err)) return duplicate(await this.findImported(c.brandId, externalId, input.brandReference ?? null));
      // Business-rule refusals (brand not active, zone not served, validation) will not succeed on retry.
      if (err instanceof DomainError && err.status < 500) return this.reject(c, reference ?? externalId, `${err.code}: ${err.message}`, 'rejected', { ...base, ...keep });
      await this.events.record({ ...base, ...keep, outcome: 'FAILED', reason: `Could not create the shipment: ${err instanceof Error ? err.message : String(err)}`, coalesce: true });
      throw err;
    }
  }

  private async cancelOrder(c: ConnectionRow, externalId: string, reference: string | null, ctx: ImportContext): Promise<InboundResult> {
    const base = { connection: c, direction: 'INBOUND' as const, kind: 'order.cancel', topic: ctx.topic ?? null, origin: ctx.origin ?? 'WEBHOOK', externalId: externalId || null, reference, replayOfId: ctx.replayOfId ?? null };
    if (!externalId) {
      await this.events.record({ ...base, outcome: 'SKIPPED', reason: 'Order id is missing', coalesce: true });
      return { ok: true, action: 'ignored', reason: 'Order id is missing' };
    }
    try {
      const cancelled = await this.intake().cancelByExternalId(c.brandId, externalId, integrationActor(c.brandId, c.provider), `Cancelled in ${storeLabel(c.provider)}`);
      const order = await this.findImported(c.brandId, externalId, null);
      if (cancelled) {
        await this.db.update(integrationConnections).set({ lastSyncAt: new Date() }).where(eq(integrationConnections.id, c.id));
        await this.events.record({ ...base, outcome: 'CANCELLED', orderId: order?.id ?? null, trackingNumber: order?.trackingNumber ?? null });
        // The order is gone from the store: whatever kept it from being imported no longer needs attention.
        await this.resolveEarlier(c.id, externalId);
      } else {
        await this.events.record({
          ...base, outcome: 'SKIPPED', orderId: order?.id ?? null, trackingNumber: order?.trackingNumber ?? null, coalesce: true,
          reason: order ? 'The shipment could not be cancelled at this stage (already picked up or finished)' : 'No shipment exists for this store order',
        });
        if (!order) await this.resolveEarlier(c.id, externalId);
      }
      return { ok: true, action: cancelled ? 'cancelled' : 'not_cancelled' };
    } catch (err) {
      if (err instanceof DomainError && err.status < 500) return this.reject(c, reference ?? externalId, `${err.code}: ${err.message}`, 'not_cancelled', { ...base, payload: ctx.payload ?? null, replayable: true });
      throw err;
    }
  }

  /** Records a non-retryable problem on the connection and tells the brand; the store still gets a 200. */
  private async reject(c: ConnectionRow, reference: string, message: string, action: InboundResult['action'], event: Omit<RecordEventInput, 'outcome' | 'reason'>): Promise<InboundResult> {
    this.log.warn(`${c.provider} ${c.shopDomain} order ${reference}: ${message}`);
    const logged = await this.events.record({ ...event, outcome: 'REJECTED', reason: message, coalesce: true });
    // A periodic pull sees the same broken order on every run: once is enough.
    const repeat = logged.coalesced && event.origin === 'RECONCILE';
    if (!repeat) {
      await this.db
        .update(integrationConnections)
        .set({ status: c.status === 'PAUSED' ? 'PAUSED' : 'ERROR', lastError: `${reference}: ${message}`.slice(0, 1000) })
        .where(eq(integrationConnections.id, c.id));
    }
    // Someone looking at the result on screen (replay, import now) does not need a notification as well.
    if (!logged.coalesced && (event.origin ?? 'WEBHOOK') !== 'REPLAY' && event.origin !== 'IMPORT') {
      await this.notifications
        .notifyBrandOwners(c.brandId, 'integration_error', { provider: storeLabel(c.provider), reference, shop: c.shopDomain, error: message.slice(0, 200) }, { data: { connectionId: c.id, link: `/brand/integrations/connections/${c.id}` } })
        .catch(() => undefined);
    }
    return { ok: false, action, reason: message };
  }

  /** A success: the connection works. Clears a stale error. */
  async markHealthy(c: Pick<ConnectionRow, 'id'>) {
    await this.db.update(integrationConnections).set({ lastSyncAt: new Date(), lastError: null }).where(eq(integrationConnections.id, c.id));
    await this.db.update(integrationConnections).set({ status: 'ACTIVE' }).where(and(eq(integrationConnections.id, c.id), eq(integrationConnections.status, 'ERROR')));
  }

  private async resolveSignatureProblems(connectionId: string) {
    await this.db
      .update(integrationEvents)
      .set({ resolvedAt: new Date() })
      .where(and(eq(integrationEvents.connectionId, connectionId), eq(integrationEvents.kind, 'signature'), eq(integrationEvents.outcome, 'REJECTED'), isNull(integrationEvents.resolvedAt)));
  }

  /** Earlier events about the same store order that needed attention are settled once the order made it (or was cancelled). */
  private async resolveEarlier(connectionId: string, externalId: string) {
    await this.db
      .update(integrationEvents)
      .set({ resolvedAt: new Date() })
      .where(
        and(
          eq(integrationEvents.connectionId, connectionId),
          eq(integrationEvents.externalId, externalId),
          eq(integrationEvents.direction, 'INBOUND'),
          inArray(integrationEvents.outcome, ['REJECTED', 'FAILED', 'SKIPPED']),
          isNull(integrationEvents.resolvedAt),
        ),
      );
  }

  /**
   * Runs a stored inbound event through the import path again. Used for
   * events that were rejected, failed or skipped — after the merchant fixed
   * the cause (address in the store, zone coverage, a paused connection …).
   */
  async replayInbound(p: Principal, e: EventRow, meta: RequestMetaInfo) {
    if (e.direction !== 'INBOUND') throw new DomainError('NOT_REPLAYABLE', 'Only store events can be replayed here', HttpStatus.CONFLICT);
    if (e.resolvedAt) throw new DomainError('NOT_REPLAYABLE', 'This event has already been dealt with', HttpStatus.CONFLICT);
    if (!e.replayable || !e.payload) throw new DomainError('NOT_REPLAYABLE', 'The data of this event is no longer stored, so it cannot be replayed', HttpStatus.CONFLICT);
    const c = await this.loadRaw(e.connectionId);
    const stored = e.payload as unknown as StoredInbound;
    let result: InboundResult;
    try {
      result = await this.process(c, { headers: stored.headers ?? {}, body: stored.body }, { origin: 'REPLAY', replayOfId: e.id });
    } catch (err) {
      result = { ok: false, action: 'rejected', reason: err instanceof Error ? err.message : String(err) };
    }
    const settled = ['created', 'duplicate', 'cancelled'].includes(result.action);
    await this.events.update(e.id, { replayedAt: new Date(), ...(settled ? { resolvedAt: new Date() } : {}) });
    await this.audit.record(p, { action: 'integration.replay_event', entity: 'IntegrationConnection', entityId: c.id, after: { eventId: e.id, reference: e.reference, result: result.action } }, meta);
    const after = await this.events.byId(e.id);
    return { result, event: after ? presentEvent(after, false) : null };
  }

  private async findImported(brandId: string, externalId: string, reference: string | null) {
    const [row] = await this.db
      .select({ id: orders.id, trackingNumber: orders.trackingNumber })
      .from(orders)
      .where(and(eq(orders.brandId, brandId), reference ? or(eq(orders.externalId, externalId), eq(orders.brandReference, reference)) : eq(orders.externalId, externalId)))
      .limit(1);
    return row ?? null;
  }

  /** Which of these store order ids already have a shipment (one query for a whole page of a pull). */
  async importedExternalIds(brandId: string, externalIds: string[]): Promise<Set<string>> {
    if (!externalIds.length) return new Set();
    const rows = await this.db.select({ externalId: orders.externalId }).from(orders).where(and(eq(orders.brandId, brandId), inArray(orders.externalId, externalIds)));
    return new Set(rows.map((r) => r.externalId).filter((v): v is string => !!v));
  }

  private async inboundConnection(id: string, provider: ConnectorProvider) {
    const [c] = await this.db.select().from(integrationConnections).where(and(eq(integrationConnections.id, id), eq(integrationConnections.provider, provider))).limit(1);
    if (!c) throw notFound('Integration', id);
    return c;
  }

  // ------------------------------------------------------------- helpers

  /** Connection the caller may see (brand users: their own brand). */
  async load(p: Principal, id: string): Promise<ConnectionRow> {
    const scope = brandScope(p);
    const [c] = await this.db
      .select()
      .from(integrationConnections)
      .where(scope ? and(eq(integrationConnections.id, id), eq(integrationConnections.brandId, scope)) : eq(integrationConnections.id, id))
      .limit(1);
    if (!c) throw notFound('Integration', id);
    return c;
  }

  async loadRaw(id: string): Promise<ConnectionRow> {
    const [c] = await this.db.select().from(integrationConnections).where(eq(integrationConnections.id, id)).limit(1);
    if (!c) throw notFound('Integration', id);
    return c;
  }

  private async domain(provider: ConnectorProvider, input: string) {
    if (isMarketplace(provider)) {
      const d = normalizeStoreRef(input);
      if (!d) throw new DomainError('INVALID_SHOP_DOMAIN', 'Enter the store domain, handle or merchant id, e.g. mystore.easy-orders.net', HttpStatus.BAD_REQUEST);
      return d;
    }
    if (provider === 'SHOPIFY') {
      const d = normalizeShopifyDomain(input);
      if (!d) throw new DomainError('INVALID_SHOP_DOMAIN', 'Use your store’s myshopify.com domain, e.g. my-store.myshopify.com', HttpStatus.BAD_REQUEST);
      return d;
    }
    const d = normalizeWooDomain(input);
    if (!d) throw new DomainError('INVALID_SHOP_DOMAIN', 'Enter the store address, e.g. shop.example.com', HttpStatus.BAD_REQUEST);
    if (config.isProd) {
      await validateWebhookUrl(`https://${d}`, { production: true }).catch(() => {
        throw new DomainError('INVALID_SHOP_DOMAIN', 'The store address must be a public host', HttpStatus.BAD_REQUEST);
      });
    }
    return d;
  }

  private async settings(brandId: string, provider: string, dto: IntegrationSettingsDto | undefined, current: ConnectorSettings): Promise<ConnectorSettings> {
    const next: ConnectorSettings = { ...current, importRules: { ...current.importRules }, syncBack: { ...current.syncBack, map: { ...current.syncBack.map } } };
    if (!dto) return next;
    if (dto.autoCreate !== undefined) next.autoCreate = dto.autoCreate;
    if (dto.defaultServiceLevel !== undefined) next.defaultServiceLevel = dto.defaultServiceLevel;
    if (dto.codGateways !== undefined) next.codGateways = dto.codGateways.map((g) => g.trim()).filter(Boolean);
    if (dto.defaultWeightGrams !== undefined) next.defaultWeightGrams = dto.defaultWeightGrams;
    if (dto.pickupLocationId !== undefined) {
      if (dto.pickupLocationId) {
        const [loc] = await this.db
          .select({ id: brandLocations.id, isActive: brandLocations.isActive })
          .from(brandLocations)
          .where(and(eq(brandLocations.id, dto.pickupLocationId), eq(brandLocations.brandId, brandId)))
          .limit(1);
        if (!loc || !loc.isActive) throw new DomainError('INVALID_LOCATION', 'Pickup location not found for this brand', HttpStatus.BAD_REQUEST);
      }
      next.pickupLocationId = dto.pickupLocationId;
    }
    if (dto.importRules) {
      const r = dto.importRules;
      if (r.payment !== undefined) next.importRules.payment = r.payment;
      if (r.skipUnpaid !== undefined) next.importRules.skipUnpaid = r.skipUnpaid;
      if (r.statuses !== undefined) next.importRules.statuses = [...new Set(r.statuses.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    }
    if (dto.syncBack) {
      const s = dto.syncBack;
      const caps = capabilitiesOf(provider);
      if (s.enabled !== undefined) {
        if (s.enabled && !caps.syncBack) throw new DomainError('SYNC_NOT_SUPPORTED', `Status updates to ${storeLabel(provider)} are not available`, HttpStatus.BAD_REQUEST);
        next.syncBack.enabled = s.enabled;
      }
      if (s.notifyCustomer !== undefined) next.syncBack.notifyCustomer = s.notifyCustomer;
      if (s.map) {
        for (const [event, action] of Object.entries(s.map)) {
          if (!(SYNC_EVENTS as readonly string[]).includes(event)) throw new DomainError('INVALID_SYNC_MAP', `${event} is not a status that can be sent to the store`, HttpStatus.BAD_REQUEST);
          const value = String(action ?? '').trim();
          if (!isValidSyncAction(provider, value)) throw new DomainError('INVALID_SYNC_MAP', `"${value}" is not something ${storeLabel(provider)} can be told for ${event}`, HttpStatus.BAD_REQUEST);
          next.syncBack.map[event as (typeof SYNC_EVENTS)[number]] = value;
        }
      }
    }
    if (dto.reconcile !== undefined) {
      if (dto.reconcile && !capabilitiesOf(provider).importOrders) throw new DomainError('IMPORT_NOT_SUPPORTED', `Pulling orders from ${storeLabel(provider)} is not available`, HttpStatus.BAD_REQUEST);
      next.reconcile = dto.reconcile;
    }
    return next;
  }

  private async presentWithHealth(c: ConnectionRow, withSecret: boolean) {
    const health = await this.events.health([c.id]);
    return this.present(c, withSecret, health.get(c.id));
  }

  /** Connection for the API: no credentials; inbound secret only for the brand owner. */
  present(c: ConnectionRow, withSecret: boolean, health?: ConnectionHealth) {
    const creds = this.clients.credentials(c);
    const webhooks = this.webhooks.summary(c);
    return {
      id: c.id,
      brandId: c.brandId,
      provider: c.provider,
      shopDomain: c.shopDomain,
      status: c.status,
      settings: withDefaultSettings(c.settings, c.provider),
      credentialsSet: Object.fromEntries(Object.entries(creds).filter(([k]) => k !== 'accessTokenExpiresAt').map(([k, v]) => [k, !!v])),
      webhookUrl: webhookUrlOf(c),
      inboundSecret: withSecret ? c.inboundSecret : undefined,
      capabilities: { ...capabilitiesOf(c.provider), apiCredentials: this.clients.hasApiCredentials(c) },
      webhooks: { supported: webhooks.supported, registered: webhooks.registered, registeredAt: webhooks.registeredAt, blocker: webhooks.blocker },
      health: health ?? null,
      lastSyncAt: c.lastSyncAt,
      lastEventAt: c.lastEventAt,
      lastReconcileAt: c.lastReconcileAt,
      lastError: c.lastError,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  /** What each platform supports, for the portal (catalog, settings forms). */
  meta() {
    return {
      syncEvents: SYNC_EVENTS,
      providers: Object.entries(SYNC_ACTIONS).map(([provider, cat]) => ({
        provider,
        label: storeLabel(provider),
        capabilities: capabilitiesOf(provider),
        syncActions: cat.actions,
        allowCustomSyncAction: cat.allowCustom,
        syncDefaults: cat.defaults,
        importStatuses: IMPORT_STATUS_HINTS[provider] ?? [],
        reportsPaid: provider === 'SHOPIFY' || provider === 'WOOCOMMERCE',
      })),
    };
  }
}

/** The store statuses offered in the import-rule picker (the platforms' own names; other values can be typed). */
const IMPORT_STATUS_HINTS: Record<string, string[]> = {
  SHOPIFY: ['pending', 'authorized', 'paid', 'partially_paid'],
  WOOCOMMERCE: ['pending', 'processing', 'on-hold', 'completed'],
  SALLA: ['payment_pending', 'under_review', 'in_progress', 'completed'],
  ZID: ['new', 'preparing', 'ready'],
  YOUCAN: [],
  EASYORDERS: ['pending', 'confirmed', 'pending_payment', 'paid', 'processing'],
};

function header(headers: RawHeaders, name: string): string | undefined {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function cleanCredentials(c: ConnectorCredentials): ConnectorCredentials {
  return Object.fromEntries(Object.entries(c).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => [k, (v as string).trim()])) as ConnectorCredentials;
}

function isDuplicateError(err: unknown): boolean {
  let cur = err as { code?: string; cause?: unknown } | undefined;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.code === 'ER_DUP_ENTRY' || cur.code === 'DUPLICATE') return true;
    cur = cur.cause as typeof cur;
  }
  return false;
}
