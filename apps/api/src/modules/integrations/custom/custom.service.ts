import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, count, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../../db/client';
import { brandLocations, brands, integrationConnections, integrationCustomConfigs, orders } from '../../../db/schema';
import { InjectDb } from '../../../core/database.module';
import { AuditService } from '../../../core/audit.service';
import { decryptJson, encryptJson, randomToken } from '../../../common/crypto';
import { DomainError, notFound } from '../../../common/errors';
import { offsetOf, paginate } from '../../../common/pagination';
import { integrationActor } from '../../../common/actor';
import { brandScope, isStaff, type Principal } from '../../../common/principal';
import type { RequestMetaInfo } from '../../../common/decorators';
import { config } from '../../../config';
import { ORDER_INTAKE, type CreateOrderInput, type OrderIntake } from '../../orders/orders.contract';
import { OrderFactoryService } from '../../orders/order-factory.service';
import { NotificationsService } from '../../notifications/notifications.service';
import { verifySignature } from '../../webhooks/signature';
import { isBrandOwner } from '../../users/access';
import { MappingError, withDefaultSettings, type ConnectorCredentials, type ConnectorSettings } from '../connectors';
import { verifyHmacAny, verifyToken, type Headers } from '../marketplaces';
import { IntegrationsService, type InboundResult } from '../integrations.service';
import type { EventOrigin } from '../integration-events.service';
import type { IntegrationSettingsDto } from '../integrations.dto';
import {
  CUSTOM_LIMITS, MappingConfigError, classifyCustom, extractOrders, listPaths, mapCustomOrder, parseMapping, readPath, type CustomMapping,
} from './custom-mapping';
import { CUSTOM_PRESETS, presetById, suggestMapping } from './custom-suggest';
import type { CreateCustomIntegrationDto, CustomIntegrationsQueryDto, UpdateCustomIntegrationDto } from './custom.dto';

type ConnectionRow = typeof integrationConnections.$inferSelect;
type ConfigRow = typeof integrationCustomConfigs.$inferSelect;

/** Largest request body accepted on the inbound route. */
export const CUSTOM_MAX_BODY_BYTES = 1024 * 1024;
/** Largest payload kept as "last received sample". */
export const CUSTOM_MAX_SAMPLE_BYTES = 64 * 1024;
/** Custom connections one brand can have. */
export const CUSTOM_MAX_CONNECTIONS = 20;

const SIGNATURE_HEADERS = ['x-goturtle-signature', 'x-signature', 'x-hub-signature-256', 'x-webhook-signature'];
const TOKEN_HEADERS = ['authorization', 'x-goturtle-token', 'x-webhook-secret', 'x-webhook-token'];

export interface CustomAuthConfig {
  allowUrlToken: boolean;
  signatureHeader: string | null;
}

export type CustomAction = InboundResult['action'] | 'unmapped' | 'would_create' | 'would_cancel' | 'batch';

/** What the order would look like in GoTurtle (dry runs and the editor preview). */
export interface OrderPreview {
  reference: string | null;
  externalId: string | null;
  recipient: { name: string; phone: string; altPhone: string | null };
  address: { line: string; building: string | null; floor: string | null; apartment: string | null; landmark: string | null; lat: number | null; lng: number | null };
  package: { description: string | null; itemsCount: number; weightGrams: number; declaredValueCents: number };
  paymentMethod: 'COD' | 'PREPAID';
  codAmountCents: number;
  serviceLevel: string;
  notes: string | null;
  /** Filled when the address could be priced (zone found, brand active …). */
  zone?: { code: string; name: string; nameAr: string | null } | null;
  totalFeesCents?: number | null;
  collectCents?: number | null;
}

export interface CustomResult {
  ok: boolean;
  action: CustomAction;
  trackingNumber?: string;
  reason?: string;
  /** Machine code of a rejection (INVALID_PHONE, NO_SHIPPING_ADDRESS, ZONE_NOT_DETECTED …). */
  code?: string;
  reference?: string | null;
  order?: OrderPreview;
}

export interface CustomBatchResult {
  ok: boolean;
  action: 'batch';
  count: number;
  summary: Record<string, number>;
  results: Array<CustomResult & { index: number }>;
}

export interface CustomInboundRequest {
  headers: Headers;
  rawBody: Buffer | undefined;
  body: unknown;
  token?: string | null;
}

const header = (h: Headers, name: string): string | undefined => {
  const v = h[name.toLowerCase()];
  return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
};

/**
 * How a request proved it knows the connection's secret:
 *  - `hmac`: HMAC-SHA256 of the raw body (hex or base64, optional `sha256=`), or the
 *    timestamped `t=…,v1=…` form GoTurtle uses for its own outbound webhooks;
 *  - `header`: the secret itself in `Authorization: Bearer`, `X-GoTurtle-Token` …;
 *  - `url`: `?token=` (only when the connection allows it).
 * A signature header that is present must verify — it never falls back to a weaker mode.
 */
export function verifyCustomRequest(req: CustomInboundRequest, secrets: Array<string | null | undefined>, auth: CustomAuthConfig): 'hmac' | 'header' | 'url' | null {
  const names = auth.signatureHeader ? [auth.signatureHeader.toLowerCase(), ...SIGNATURE_HEADERS] : SIGNATURE_HEADERS;
  for (const name of names) {
    const given = header(req.headers, name);
    if (!given) continue;
    if (verifyHmacAny(req.rawBody, given, secrets)) return 'hmac';
    if (req.rawBody && /(^|,)\s*t=\d+/.test(given) && secrets.some((s) => !!s && verifySignature(s, req.rawBody!.toString('utf8'), given))) return 'hmac';
    return null;
  }
  for (const name of TOKEN_HEADERS) {
    if (verifyToken(header(req.headers, name), secrets)) return 'header';
  }
  if (auth.allowUrlToken && verifyToken(req.token ?? null, secrets)) return 'url';
  return null;
}

const authOf = (cfg: ConfigRow | null | undefined): CustomAuthConfig => ({
  allowUrlToken: cfg?.auth?.allowUrlToken !== false,
  signatureHeader: cfg?.auth?.signatureHeader ?? null,
});

function toPreview(input: CreateOrderInput): OrderPreview {
  const orderId = (input.metadata?.integration as { orderId?: string | null } | undefined)?.orderId ?? null;
  return {
    reference: input.brandReference ?? null,
    externalId: orderId,
    recipient: { name: input.recipient.name, phone: input.recipient.phone, altPhone: input.recipient.altPhone ?? null },
    address: {
      line: input.address.line, building: input.address.building ?? null, floor: input.address.floor ?? null, apartment: input.address.apartment ?? null,
      landmark: input.address.landmark ?? null, lat: input.address.lat ?? null, lng: input.address.lng ?? null,
    },
    package: {
      description: input.package?.description ?? null, itemsCount: input.package?.itemsCount ?? 1, weightGrams: input.package?.weightGrams ?? 1000,
      declaredValueCents: input.package?.declaredValueCents ?? 0,
    },
    paymentMethod: input.paymentMethod === 'PREPAID' ? 'PREPAID' : 'COD',
    codAmountCents: input.codAmountCents,
    serviceLevel: input.serviceLevel ?? 'STANDARD',
    notes: input.notes ?? null,
  };
}

/**
 * Universal ("custom") connector: any website, form or automation tool POSTs
 * its order JSON to a per-connection webhook; a brand-defined field mapping
 * turns it into a GoTurtle order through the same idempotent intake the
 * built-in connectors use.
 */
@Injectable()
export class CustomIntegrationsService implements OnModuleInit {
  private readonly log = new Logger('CustomIntegrations');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly moduleRef: ModuleRef,
    private readonly notifications: NotificationsService,
    private readonly integrations: IntegrationsService,
  ) {}

  /** "Try again" on a logged custom-connection event re-runs that one order through the saved mapping. */
  onModuleInit() {
    this.integrations.registerReplayHandler('CUSTOM', async (c, stored, ctx) => {
      const [cfg] = await this.db.select().from(integrationCustomConfigs).where(eq(integrationCustomConfigs.connectionId, c.id)).limit(1);
      const mapping = this.savedMapping(cfg ?? null);
      if (!mapping) return { ok: false, action: 'ignored', reason: 'This connection has no field mapping yet' };
      const r = await this.one(c, mapping, stored.body, { dryRun: false, ignoreSwitches: true, origin: ctx.origin, replayOfId: ctx.replayOfId });
      return r as InboundResult;
    });
  }

  private intake(): OrderIntake {
    try {
      return this.moduleRef.get<OrderIntake>(ORDER_INTAKE, { strict: false });
    } catch {
      throw new DomainError('ORDER_INTAKE_UNAVAILABLE', 'Order creation is not available right now', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /** Read-only validation + pricing (zone, fees). Absent in some test setups — the preview then skips pricing. */
  private factory(): OrderFactoryService | null {
    try {
      return this.moduleRef.get(OrderFactoryService, { strict: false });
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------- management

  presets() {
    return CUSTOM_PRESETS.map((p) => ({ id: p.id, kind: p.kind, label: p.label, note: p.note, docsUrl: p.docsUrl ?? null, mapping: p.mapping, sample: p.sample }));
  }

  async list(p: Principal, q: CustomIntegrationsQueryDto) {
    const scope = brandScope(p);
    const conds: SQL[] = [eq(integrationConnections.provider, 'CUSTOM')];
    if (scope) conds.push(eq(integrationConnections.brandId, scope));
    else if (q.brandId) conds.push(eq(integrationConnections.brandId, q.brandId));
    const where = and(...conds);
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({ c: integrationConnections, cfg: integrationCustomConfigs, brandName: brands.name })
        .from(integrationConnections)
        .innerJoin(brands, eq(brands.id, integrationConnections.brandId))
        .leftJoin(integrationCustomConfigs, eq(integrationCustomConfigs.connectionId, integrationConnections.id))
        .where(where)
        .orderBy(desc(integrationConnections.createdAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(integrationConnections).where(where),
    ]);
    return paginate(rows.map((r) => ({ ...this.present(r.c, r.cfg, false, false), brandName: r.brandName })), Number(n), q);
  }

  async get(p: Principal, id: string) {
    const { c, cfg } = await this.load(p, id);
    return this.present(c, cfg, !isStaff(p) && isBrandOwner(p), true);
  }

  async create(brandId: string, dto: CreateCustomIntegrationDto, actor: Principal, meta: RequestMetaInfo) {
    const name = cleanName(dto.name);
    const preset = dto.presetId ? presetById(dto.presetId) : null;
    if (dto.presetId && !preset) throw new DomainError('UNKNOWN_PRESET', `Unknown preset ${dto.presetId}`, HttpStatus.BAD_REQUEST);
    const settings = await this.settings(brandId, dto.settings, withDefaultSettings(null));
    const [{ n }] = await this.db.select({ n: count() }).from(integrationConnections).where(and(eq(integrationConnections.brandId, brandId), eq(integrationConnections.provider, 'CUSTOM')));
    if (Number(n) >= CUSTOM_MAX_CONNECTIONS) throw new DomainError('TOO_MANY_INTEGRATIONS', `A brand can have at most ${CUSTOM_MAX_CONNECTIONS} custom connections`, HttpStatus.UNPROCESSABLE_ENTITY);
    await this.assertNameFree(brandId, name, null);
    const signingSecret = dto.signingSecret?.trim();
    const [row] = await this.db
      .insert(integrationConnections)
      .values({
        brandId, provider: 'CUSTOM', shopDomain: name, settings: settings as unknown as Record<string, unknown>,
        credentials: signingSecret ? encryptJson({ webhookSecret: signingSecret } satisfies ConnectorCredentials) : null,
        inboundSecret: `gtin_${randomToken(24)}`, status: 'ACTIVE',
      })
      .$returningId();
    await this.db.insert(integrationCustomConfigs).values({
      connectionId: row.id,
      mapping: preset ? (preset.mapping as unknown as Record<string, unknown>) : null,
      auth: { allowUrlToken: true, signatureHeader: null },
    });
    await this.audit.record(actor, { action: 'integration.create', entity: 'IntegrationConnection', entityId: row.id, after: { provider: 'CUSTOM', name, settings, presetId: preset?.id ?? null } }, meta);
    const fresh = await this.loadRaw(row.id);
    return this.present(fresh.c, fresh.cfg, true, true);
  }

  async update(p: Principal, id: string, dto: UpdateCustomIntegrationDto, meta: RequestMetaInfo) {
    const { c, cfg } = await this.load(p, id);
    const patch: Partial<typeof integrationConnections.$inferInsert> = {};
    if (dto.name !== undefined) {
      const name = cleanName(dto.name);
      if (name !== c.shopDomain) await this.assertNameFree(c.brandId, name, c.id);
      patch.shopDomain = name;
    }
    if (dto.settings !== undefined) patch.settings = (await this.settings(c.brandId, dto.settings, withDefaultSettings(c.settings))) as unknown as Record<string, unknown>;
    if (dto.status !== undefined) {
      patch.status = dto.status;
      if (dto.status === 'ACTIVE') patch.lastError = null;
    }
    if (dto.signingSecret !== undefined) {
      const merged: ConnectorCredentials = { ...this.credentials(c) };
      if (dto.signingSecret.trim()) merged.webhookSecret = dto.signingSecret.trim();
      else delete merged.webhookSecret;
      patch.credentials = Object.keys(merged).length ? encryptJson(merged) : null;
    }
    if (Object.keys(patch).length) await this.db.update(integrationConnections).set(patch).where(eq(integrationConnections.id, id));
    if (dto.auth !== undefined) {
      const current = authOf(cfg);
      const auth: CustomAuthConfig = {
        allowUrlToken: dto.auth.allowUrlToken ?? current.allowUrlToken,
        signatureHeader: dto.auth.signatureHeader === undefined ? current.signatureHeader : dto.auth.signatureHeader || null,
      };
      await this.upsertConfig(id, { auth });
    }
    await this.audit.record(p, {
      action: 'integration.update', entity: 'IntegrationConnection', entityId: id,
      before: { name: c.shopDomain, status: c.status, settings: c.settings },
      after: { ...patch, credentials: dto.signingSecret !== undefined ? '[updated]' : undefined, auth: dto.auth },
    }, meta);
    const fresh = await this.loadRaw(id);
    return this.present(fresh.c, fresh.cfg, isBrandOwner(p), true);
  }

  async remove(p: Principal, id: string, meta: RequestMetaInfo) {
    const { c } = await this.load(p, id);
    await this.db.delete(integrationCustomConfigs).where(eq(integrationCustomConfigs.connectionId, id));
    await this.db.delete(integrationConnections).where(eq(integrationConnections.id, id));
    await this.audit.record(p, { action: 'integration.delete', entity: 'IntegrationConnection', entityId: id, before: { provider: 'CUSTOM', name: c.shopDomain } }, meta);
    return { deleted: true };
  }

  async rotateSecret(p: Principal, id: string, meta: RequestMetaInfo) {
    await this.load(p, id);
    const inboundSecret = `gtin_${randomToken(24)}`;
    await this.db.update(integrationConnections).set({ inboundSecret }).where(eq(integrationConnections.id, id));
    await this.audit.record(p, { action: 'integration.rotate_secret', entity: 'IntegrationConnection', entityId: id }, meta);
    return { id, inboundSecret };
  }

  // ------------------------------------------------------------- mapping editor

  async getMapping(p: Principal, id: string) {
    const { cfg } = await this.load(p, id);
    return { mapping: this.savedMapping(cfg), configured: !!cfg?.mapping };
  }

  async setMapping(p: Principal, id: string, raw: unknown, meta: RequestMetaInfo) {
    const { c, cfg } = await this.load(p, id);
    const mapping = this.parse(raw, true);
    await this.upsertConfig(id, { mapping: mapping as unknown as Record<string, unknown> });
    // A corrected mapping clears the "last order was rejected" state.
    if (c.status === 'ERROR') await this.db.update(integrationConnections).set({ status: 'ACTIVE', lastError: null }).where(eq(integrationConnections.id, id));
    await this.audit.record(p, { action: 'integration.mapping', entity: 'IntegrationConnection', entityId: id, before: { mapping: cfg?.mapping ?? null }, after: { mapping } }, meta);
    return { mapping, configured: true };
  }

  async sample(p: Principal, id: string) {
    const { cfg } = await this.load(p, id);
    return { sample: cfg?.lastSample ?? null, receivedAt: cfg?.lastSampleAt ?? null, info: cfg?.lastSampleInfo ?? null, receivedCount: cfg?.receivedCount ?? 0 };
  }

  async clearSample(p: Principal, id: string) {
    await this.load(p, id);
    await this.upsertConfig(id, { lastSample: null, lastSampleAt: null, lastSampleInfo: null });
    return { cleared: true };
  }

  /** Proposes a mapping for a sample (the given one, or the last payload received). */
  async suggest(p: Principal, id: string, sample: unknown) {
    const { cfg } = await this.load(p, id);
    const payload = this.sampleOrThrow(sample, cfg);
    const s = suggestMapping(payload);
    const order = extractOrders(payload, s.mapping).orders[0] ?? payload;
    return { ...s, paths: listPaths(order), itemPaths: this.itemPaths(order, s.mapping) };
  }

  /**
   * Maps a sample with the mapping being edited (or the saved one) and prices it,
   * without creating anything. Returns the would-be order or the precise rejection.
   */
  async preview(p: Principal, id: string, sample: unknown, rawMapping: unknown) {
    const { c, cfg } = await this.load(p, id);
    const payload = this.sampleOrThrow(sample, cfg);
    const mapping = rawMapping !== undefined && rawMapping !== null ? this.parse(rawMapping, false) : this.savedMapping(cfg);
    if (!mapping) throw new DomainError('NO_MAPPING', 'This connection has no field mapping yet', HttpStatus.UNPROCESSABLE_ENTITY);
    const extracted = extractOrders(payload, mapping);
    const order = extracted.orders[0];
    const base = { batch: extracted.batch, count: extracted.orders.length + extracted.overflow, paths: listPaths(order ?? payload), itemPaths: this.itemPaths(order ?? payload, mapping) };
    if (order === undefined) {
      return { ...base, result: { ok: false, action: 'rejected', code: 'INVALID_PAYLOAD', reason: mapping.root ? `No order was found at "${mapping.root}" in the sample` : 'The sample is not a JSON object' } satisfies CustomResult };
    }
    return { ...base, result: await this.one(c, mapping, order, { dryRun: true, ignoreSwitches: true }) };
  }

  /** "Send test": runs a payload through the real inbound path in dry-run mode (nothing is created or cancelled). */
  async test(p: Principal, id: string, sample: unknown) {
    const { c, cfg } = await this.load(p, id);
    const payload = this.sampleOrThrow(sample, cfg);
    return this.process(c, cfg, payload, { dryRun: true });
  }

  // ------------------------------------------------------------- inbound

  /**
   * Public webhook. 404 unknown connection, 401 bad credentials, 413 body too
   * large, 200 for everything else — including orders that cannot be mapped
   * (the reason is in the body and on the connection), so senders do not retry forever.
   */
  async inbound(connectionId: string, req: CustomInboundRequest): Promise<CustomResult | CustomBatchResult> {
    const [row] = await this.db
      .select({ c: integrationConnections, cfg: integrationCustomConfigs })
      .from(integrationConnections)
      .leftJoin(integrationCustomConfigs, eq(integrationCustomConfigs.connectionId, integrationConnections.id))
      .where(and(eq(integrationConnections.id, connectionId), eq(integrationConnections.provider, 'CUSTOM')))
      .limit(1);
    if (!row) throw notFound('Integration', connectionId);
    const { c, cfg } = row;
    if (!verifyCustomRequest(req, [this.credentials(c).webhookSecret, c.inboundSecret], authOf(cfg))) {
      throw new DomainError('INVALID_SIGNATURE', 'Webhook signature or secret is invalid', HttpStatus.UNAUTHORIZED);
    }
    const bytes = req.rawBody?.length ?? Buffer.byteLength(JSON.stringify(req.body ?? null));
    if (bytes > CUSTOM_MAX_BODY_BYTES) throw new DomainError('PAYLOAD_TOO_LARGE', `The request body is larger than ${CUSTOM_MAX_BODY_BYTES / 1024} KB`, HttpStatus.PAYLOAD_TOO_LARGE);
    if (c.status === 'PAUSED') return { ok: true, action: 'ignored', reason: 'Connection is paused' };

    const result = await this.process(c, cfg, req.body, { dryRun: false });
    const first = 'results' in result ? result.results.find((r) => !r.ok) ?? result.results[0] : result;
    const keep = bytes <= CUSTOM_MAX_SAMPLE_BYTES;
    const seen = {
      ...(keep ? { lastSample: req.body ?? null } : {}),
      lastSampleAt: new Date(),
      lastSampleInfo: { contentType: header(req.headers, 'content-type')?.split(';')[0] ?? null, bytes, truncated: !keep, action: result.action, reason: first?.reason?.slice(0, 300) ?? null },
    };
    await this.db
      .insert(integrationCustomConfigs)
      .values({ ...seen, connectionId: c.id, receivedCount: 1 })
      .onDuplicateKeyUpdate({ set: { ...seen, receivedCount: sql`${integrationCustomConfigs.receivedCount} + 1` } })
      .catch((err) => this.log.warn(`could not store the sample of ${c.id}: ${err instanceof Error ? err.message : String(err)}`));
    return result;
  }

  /** Shared by the public webhook and the dry-run test. */
  private async process(c: ConnectionRow, cfg: ConfigRow | null, body: unknown, opts: { dryRun: boolean }): Promise<CustomResult | CustomBatchResult> {
    const mapping = this.savedMapping(cfg);
    if (!mapping) {
      return { ok: false, action: 'unmapped', code: 'NO_MAPPING', reason: 'This connection has no field mapping yet. The payload was saved as a sample — finish the mapping in GoTurtle to start creating orders.' };
    }
    const extracted = extractOrders(body, mapping);
    if (extracted.overflow) {
      const total = extracted.orders.length + extracted.overflow;
      return this.reject(c, 'batch', 'BATCH_TOO_LARGE', `${total} orders in one request (the limit is ${CUSTOM_LIMITS.maxBatch}) — nothing was imported`, opts.dryRun);
    }
    if (!extracted.orders.length) {
      return this.reject(c, 'payload', 'INVALID_PAYLOAD', mapping.root ? `No order was found at "${mapping.root}" in the request body` : 'The request body is not a JSON object', opts.dryRun);
    }
    if (!extracted.batch) return this.one(c, mapping, extracted.orders[0], { dryRun: opts.dryRun });
    const results: CustomBatchResult['results'] = [];
    const summary: Record<string, number> = {};
    for (const [index, order] of extracted.orders.entries()) {
      const r = await this.one(c, mapping, order, { dryRun: opts.dryRun });
      results.push({ index, ...r });
      summary[r.action] = (summary[r.action] ?? 0) + 1;
    }
    return { ok: results.every((r) => r.ok), action: 'batch', count: results.length, summary, results };
  }

  private async one(c: ConnectionRow, mapping: CustomMapping, order: unknown, opts: { dryRun: boolean; ignoreSwitches?: boolean; origin?: EventOrigin; replayOfId?: string | null }): Promise<CustomResult> {
    const settings = withDefaultSettings(c.settings);
    const event = classifyCustom(order, mapping);
    const reference = event.reference;
    if (event.kind === 'ignore') return { ok: true, action: 'ignored', reason: event.reason, reference };
    if (event.kind === 'cancel') {
      if (event.autoId) return { ok: true, action: 'ignored', reason: 'A cancellation needs the order id — map the order id field', reference };
      if (opts.dryRun) {
        const existing = await this.findImported(c.brandId, event.externalId, null);
        return { ok: true, action: 'would_cancel', reference, trackingNumber: existing?.trackingNumber, reason: existing ? undefined : 'No order with this id has been imported yet' };
      }
      return { ...(await this.cancel(c, event.externalId, reference)), reference };
    }
    if (!settings.autoCreate && !opts.ignoreSwitches) return { ok: true, action: 'ignored', reason: 'Automatic order creation is off', reference };
    const map = () => mapCustomOrder(order, mapping, { brandId: c.brandId, connectionId: c.id, shopDomain: c.shopDomain, settings });
    if (!opts.dryRun) {
      // Kept with the event (redacted, size-capped) so a refused order can be replayed once the mapping is fixed.
      const payload = { headers: {}, body: order } as unknown as Record<string, unknown>;
      const r = await this.integrations.importMappedOrder(c, event.externalId, map, reference, { origin: opts.origin ?? 'WEBHOOK', topic: 'custom.order', payload, replayOfId: opts.replayOfId ?? null });
      return { ...r, reference, code: r.ok ? undefined : r.reason?.split(':')[0] };
    }
    return this.dryRun(c, event.externalId, reference, map);
  }

  /** Everything the real import checks, without writing: mapping, duplicates, brand, pickup location, zone, fees. */
  private async dryRun(c: ConnectionRow, externalId: string, reference: string | null, map: () => CreateOrderInput): Promise<CustomResult> {
    let input: CreateOrderInput;
    try {
      input = map();
    } catch (err) {
      if (err instanceof MappingError) return { ok: false, action: 'rejected', code: err.code, reason: `${err.code}: ${err.message}`, reference };
      throw err;
    }
    const order = toPreview(input);
    const existing = await this.findImported(c.brandId, externalId, reference);
    if (existing) return { ok: true, action: 'duplicate', trackingNumber: existing.trackingNumber, reference, order, reason: 'An order with this id or reference already exists — it would not be created twice' };
    const factory = this.factory();
    if (factory) {
      try {
        const prepared = await factory.prepare(input);
        order.zone = { code: prepared.zone.code, name: prepared.zone.nameEn, nameAr: prepared.zone.nameAr ?? null };
        order.totalFeesCents = prepared.quote.totalFeesCents;
        order.collectCents = prepared.quote.collectFromRecipientCents;
      } catch (err) {
        if (err instanceof DomainError && err.status < 500) return { ok: false, action: 'rejected', code: err.code, reason: `${err.code}: ${err.message}`, reference, order };
        throw err;
      }
    }
    return { ok: true, action: 'would_create', reference, order };
  }

  private async cancel(c: ConnectionRow, externalId: string, reference: string | null): Promise<CustomResult> {
    try {
      const cancelled = await this.intake().cancelByExternalId(c.brandId, externalId, integrationActor(c.brandId, c.provider), `Cancelled in ${c.shopDomain}`.slice(0, 200));
      await this.db.update(integrationConnections).set({ lastSyncAt: new Date() }).where(eq(integrationConnections.id, c.id));
      return { ok: true, action: cancelled ? 'cancelled' : 'not_cancelled' };
    } catch (err) {
      if (err instanceof DomainError && err.status < 500) return this.reject(c, reference ?? externalId, err.code, err.message, false, 'not_cancelled');
      throw err;
    }
  }

  /** Records a non-retryable problem on the connection and tells the brand; the sender still gets a 200. */
  private async reject(c: ConnectionRow, reference: string, code: string, message: string, dryRun: boolean, action: CustomAction = 'rejected'): Promise<CustomResult> {
    const reason = `${code}: ${message}`;
    if (!dryRun) {
      this.log.warn(`CUSTOM ${c.shopDomain} ${reference}: ${reason}`);
      await this.db.update(integrationConnections).set({ status: 'ERROR', lastError: `${reference}: ${reason}`.slice(0, 1000) }).where(eq(integrationConnections.id, c.id));
      await this.notifications
        .notifyBrandOwners(c.brandId, 'integration_error', { provider: 'Custom integration', reference, shop: c.shopDomain, error: reason.slice(0, 200) }, { data: { connectionId: c.id, link: '/brand/integrations/custom' } })
        .catch(() => undefined);
    }
    return { ok: false, action, code, reason };
  }

  private async findImported(brandId: string, externalId: string, reference: string | null) {
    const [row] = await this.db
      .select({ id: orders.id, trackingNumber: orders.trackingNumber })
      .from(orders)
      .where(and(eq(orders.brandId, brandId), reference ? or(eq(orders.externalId, externalId), eq(orders.brandReference, reference)) : eq(orders.externalId, externalId)))
      .limit(1);
    return row ?? null;
  }

  // ------------------------------------------------------------- helpers

  private parse(raw: unknown, complete: boolean): CustomMapping {
    try {
      return parseMapping(raw, { complete });
    } catch (err) {
      if (err instanceof MappingConfigError) throw new DomainError('INVALID_MAPPING', err.message.slice(0, 500), HttpStatus.BAD_REQUEST, { issues: err.issues });
      throw err;
    }
  }

  /** The stored mapping, re-validated leniently (it was validated strictly when saved; presets may be incomplete). */
  private savedMapping(cfg: ConfigRow | null | undefined): CustomMapping | null {
    if (!cfg?.mapping) return null;
    try {
      return parseMapping(cfg.mapping, { complete: false });
    } catch {
      this.log.error(`stored mapping of integration ${cfg.connectionId} is invalid`);
      return null;
    }
  }

  private sampleOrThrow(sample: unknown, cfg: ConfigRow | null | undefined): unknown {
    const payload = sample !== undefined && sample !== null ? sample : cfg?.lastSample;
    if (payload === undefined || payload === null) {
      throw new DomainError('NO_SAMPLE', 'Paste a sample order, or send one to the webhook URL first', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (typeof payload !== 'object') throw new DomainError('INVALID_SAMPLE', 'The sample must be a JSON object or a list of objects', HttpStatus.BAD_REQUEST);
    if (Buffer.byteLength(JSON.stringify(payload)) > CUSTOM_MAX_BODY_BYTES) throw new DomainError('PAYLOAD_TOO_LARGE', 'The sample is too large', HttpStatus.PAYLOAD_TOO_LARGE);
    return payload;
  }

  /** Paths inside one line item, for the editor's item dropdowns. */
  private itemPaths(order: unknown, mapping: CustomMapping) {
    if (!mapping.items) return [];
    const list = readPath(order, mapping.items.path);
    const first = Array.isArray(list) ? list.find((x) => !!x && typeof x === 'object' && !Array.isArray(x)) : undefined;
    return first ? listPaths(first, { maxPaths: 100, maxDepth: 4 }) : [];
  }

  private async assertNameFree(brandId: string, name: string, exceptId: string | null) {
    const [existing] = await this.db
      .select({ id: integrationConnections.id })
      .from(integrationConnections)
      .where(and(eq(integrationConnections.brandId, brandId), eq(integrationConnections.provider, 'CUSTOM'), eq(integrationConnections.shopDomain, name)))
      .limit(1);
    if (existing && existing.id !== exceptId) throw new DomainError('INTEGRATION_EXISTS', 'You already have a custom connection with this name', HttpStatus.CONFLICT);
  }

  private async settings(brandId: string, dto: IntegrationSettingsDto | undefined, current: ConnectorSettings): Promise<ConnectorSettings> {
    const next: ConnectorSettings = { ...current };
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
    return next;
  }

  private async upsertConfig(connectionId: string, patch: Partial<Omit<typeof integrationCustomConfigs.$inferInsert, 'connectionId'>>) {
    await this.db.insert(integrationCustomConfigs).values({ ...patch, connectionId }).onDuplicateKeyUpdate({ set: patch });
  }

  private async load(p: Principal, id: string) {
    const scope = brandScope(p);
    const [row] = await this.db
      .select({ c: integrationConnections, cfg: integrationCustomConfigs })
      .from(integrationConnections)
      .leftJoin(integrationCustomConfigs, eq(integrationCustomConfigs.connectionId, integrationConnections.id))
      .where(and(eq(integrationConnections.id, id), eq(integrationConnections.provider, 'CUSTOM'), ...(scope ? [eq(integrationConnections.brandId, scope)] : [])))
      .limit(1);
    if (!row) throw notFound('Integration', id);
    return row;
  }

  private async loadRaw(id: string) {
    const [row] = await this.db
      .select({ c: integrationConnections, cfg: integrationCustomConfigs })
      .from(integrationConnections)
      .leftJoin(integrationCustomConfigs, eq(integrationCustomConfigs.connectionId, integrationConnections.id))
      .where(eq(integrationConnections.id, id))
      .limit(1);
    if (!row) throw notFound('Integration', id);
    return row;
  }

  private credentials(c: ConnectionRow): ConnectorCredentials {
    if (!c.credentials) return {};
    try {
      return decryptJson<ConnectorCredentials>(c.credentials);
    } catch {
      this.log.error(`credentials of integration ${c.id} cannot be decrypted (ENCRYPTION_KEY changed?)`);
      return {};
    }
  }

  /** Connection for the API: never the signing secret; the inbound secret only for the brand owner. */
  private present(c: ConnectionRow, cfg: ConfigRow | null, withSecret: boolean, withMapping: boolean) {
    return {
      id: c.id,
      brandId: c.brandId,
      provider: 'CUSTOM' as const,
      name: c.shopDomain,
      status: c.status,
      settings: withDefaultSettings(c.settings),
      webhookUrl: `${config.appUrl}/api/v1/integrations/custom/${c.id}/orders`,
      inboundSecret: withSecret ? c.inboundSecret : undefined,
      signingSecretSet: !!this.credentials(c).webhookSecret,
      auth: authOf(cfg),
      mappingConfigured: !!cfg?.mapping,
      mapping: withMapping ? this.savedMapping(cfg) : undefined,
      receivedCount: cfg?.receivedCount ?? 0,
      lastSampleAt: cfg?.lastSampleAt ?? null,
      lastSampleInfo: cfg?.lastSampleInfo ?? null,
      lastSyncAt: c.lastSyncAt,
      lastError: c.lastError,
      limits: withMapping ? { maxBatch: CUSTOM_LIMITS.maxBatch, maxBodyBytes: CUSTOM_MAX_BODY_BYTES } : undefined,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }
}

function cleanName(input: string): string {
  // eslint-disable-next-line no-control-regex
  const name = input.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (name.length < 2) throw new DomainError('INVALID_NAME', 'Give the connection a name (at least 2 characters)', HttpStatus.BAD_REQUEST);
  return name.slice(0, 80);
}
