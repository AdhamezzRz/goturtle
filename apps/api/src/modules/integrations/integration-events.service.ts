import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, isNotNull, isNull, like, lt, lte, max, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { brands, integrationConnections, integrationEvents } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { JobsService } from '../../core/jobs.service';
import { notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { brandScope, type Principal } from '../../common/principal';
import type { IntegrationEventsQueryDto } from './integrations.dto';

export type EventRow = typeof integrationEvents.$inferSelect;
export type EventDirection = EventRow['direction'];
export type EventOutcome = EventRow['outcome'];
export type EventOrigin = EventRow['origin'];

/** Largest payload kept for replay, after redaction. Bigger payloads are logged without a body (not replayable). */
export const MAX_EVENT_PAYLOAD_BYTES = 96 * 1024;
/** Rows are deleted after this many days … */
export const EVENT_RETENTION_DAYS = 90;
/** … and the stored payload of events that need no action is dropped earlier. */
export const PAYLOAD_RETENTION_DAYS = 30;

/** Outcomes that mean "nothing left to do" (their payload is only kept for a short while). */
const SETTLED: EventOutcome[] = ['CREATED', 'DUPLICATE', 'CANCELLED', 'SKIPPED', 'SYNCED'];
/** Outcomes a merchant should look at. */
export const ATTENTION: EventOutcome[] = ['REJECTED', 'FAILED'];

const SECRET_KEY = /(pass(word)?|secret|token|authori[sz]ation|api[-_]?key|signature|hmac|credit[-_]?card|card[-_]?(number|no)|cvv|cvc|iban|order_key)/i;
const SECRET_VALUE = /^(shpat_|shpss_|shpca_|ck_[0-9a-f]{8}|cs_[0-9a-f]{8}|gtin_|gt_live_|bearer\s+\S)/i;
export const REDACTED = '[redacted]';

/** Deep copy with obvious secrets replaced (keys such as token / secret / password / card, and token-looking values). */
export function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 12) return null;
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) && v !== null && v !== undefined && v !== '' ? REDACTED : redactSecrets(v, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && SECRET_VALUE.test(value)) return REDACTED;
  return value;
}

/** Redacts and size-caps a payload. `payload` is null when it was too large to keep. */
export function preparePayload(raw: Record<string, unknown> | null | undefined): { payload: Record<string, unknown> | null; bytes: number; tooLarge: boolean } {
  if (!raw) return { payload: null, bytes: 0, tooLarge: false };
  const clean = redactSecrets(raw) as Record<string, unknown>;
  const bytes = Buffer.byteLength(JSON.stringify(clean));
  if (bytes > MAX_EVENT_PAYLOAD_BYTES) return { payload: null, bytes, tooLarge: true };
  return { payload: clean, bytes, tooLarge: false };
}

export interface RecordEventInput {
  connection: { id: string; brandId: string };
  direction: EventDirection;
  kind: string;
  outcome: EventOutcome;
  topic?: string | null;
  origin?: EventOrigin;
  externalId?: string | null;
  reference?: string | null;
  reason?: string | null;
  orderId?: string | null;
  trackingNumber?: string | null;
  /** Stored (redacted, capped) so the event can be reprocessed. */
  payload?: Record<string, unknown> | null;
  /** Whether replaying makes sense for this event (needs a stored payload). */
  replayable?: boolean;
  replayOfId?: string | null;
  dedupeKey?: string | null;
  attempts?: number;
  nextAttemptAt?: Date | null;
  httpStatus?: number | null;
  /**
   * Fold into the previous event of the same order when it had the same
   * kind / outcome / reason (bumps its counter instead of adding a row).
   */
  coalesce?: boolean;
}

/**
 * The per-connection event log: what arrived from the store, what was pushed
 * back, what happened and why. Also owns the retention sweep.
 */
@Injectable()
export class IntegrationEventsService implements OnModuleInit {
  private readonly log = new Logger('IntegrationEvents');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'integrations.housekeeping', everySeconds: 3600, timeoutSeconds: 60, run: async () => {
      const r = await this.prune();
      return `events deleted ${r.deleted}, payloads dropped ${r.payloadsDropped}`;
    } });
  }

  /** Writes one event. Never throws (a broken log must not break order intake). */
  async record(e: RecordEventInput): Promise<{ id: string | null; coalesced: boolean }> {
    try {
      const reason = e.reason ? e.reason.slice(0, 1000) : null;
      if (e.coalesce) {
        const previous = await this.latestFor(e.connection.id, e.direction, e.externalId ?? null, e.kind);
        if (previous && previous.outcome === e.outcome && (previous.reason ?? null) === reason && !previous.resolvedAt) {
          await this.db.update(integrationEvents).set({ attempts: sql`${integrationEvents.attempts} + 1`, updatedAt: new Date() }).where(eq(integrationEvents.id, previous.id));
          await this.touchConnection(e.connection.id);
          return { id: previous.id, coalesced: true };
        }
      }
      const prepared = preparePayload(e.payload);
      const [row] = await this.db
        .insert(integrationEvents)
        .values({
          connectionId: e.connection.id,
          brandId: e.connection.brandId,
          direction: e.direction,
          kind: e.kind.slice(0, 40),
          topic: e.topic ? e.topic.slice(0, 120) : null,
          origin: e.origin ?? 'WEBHOOK',
          externalId: e.externalId ? e.externalId.slice(0, 100) : null,
          reference: e.reference ? e.reference.slice(0, 100) : null,
          outcome: e.outcome,
          reason: prepared.tooLarge ? `${reason ?? ''}${reason ? ' — ' : ''}payload too large to keep (${Math.round(prepared.bytes / 1024)} KB)`.slice(0, 1000) : reason,
          orderId: e.orderId ?? null,
          trackingNumber: e.trackingNumber ?? null,
          payload: prepared.payload,
          payloadBytes: prepared.bytes,
          replayable: !!e.replayable && !!prepared.payload,
          replayOfId: e.replayOfId ?? null,
          dedupeKey: e.dedupeKey ?? null,
          attempts: e.attempts ?? 1,
          nextAttemptAt: e.nextAttemptAt ?? null,
          httpStatus: e.httpStatus ?? null,
        })
        .$returningId();
      await this.touchConnection(e.connection.id);
      return { id: row.id, coalesced: false };
    } catch (err) {
      if (isDuplicateKey(err)) return { id: null, coalesced: true };
      this.log.error(`could not record ${e.direction} ${e.kind} event for connection ${e.connection.id}: ${err instanceof Error ? err.message : String(err)}`);
      return { id: null, coalesced: false };
    }
  }

  private async touchConnection(connectionId: string) {
    await this.db.update(integrationConnections).set({ lastEventAt: new Date() }).where(eq(integrationConnections.id, connectionId));
  }

  private async latestFor(connectionId: string, direction: EventDirection, externalId: string | null, kind: string) {
    const [row] = await this.db
      .select({ id: integrationEvents.id, outcome: integrationEvents.outcome, reason: integrationEvents.reason, resolvedAt: integrationEvents.resolvedAt })
      .from(integrationEvents)
      .where(
        and(
          eq(integrationEvents.connectionId, connectionId),
          eq(integrationEvents.direction, direction),
          eq(integrationEvents.kind, kind),
          externalId ? eq(integrationEvents.externalId, externalId) : isNull(integrationEvents.externalId),
        ),
      )
      .orderBy(desc(integrationEvents.createdAt), desc(integrationEvents.id))
      .limit(1);
    return row ?? null;
  }

  /** External ids of this connection that already have an inbound order event (so a re-import does not repeat them). */
  async knownExternalIds(connectionId: string, externalIds: string[]): Promise<Map<string, EventOutcome>> {
    const out = new Map<string, EventOutcome>();
    if (!externalIds.length) return out;
    const rows = await this.db
      .select({ externalId: integrationEvents.externalId, outcome: integrationEvents.outcome })
      .from(integrationEvents)
      .where(and(eq(integrationEvents.connectionId, connectionId), eq(integrationEvents.direction, 'INBOUND'), inArray(integrationEvents.externalId, externalIds), isNull(integrationEvents.resolvedAt)))
      .orderBy(integrationEvents.createdAt);
    for (const r of rows) if (r.externalId) out.set(r.externalId, r.outcome);
    return out;
  }

  async update(id: string, patch: Partial<typeof integrationEvents.$inferInsert>) {
    await this.db.update(integrationEvents).set(patch).where(eq(integrationEvents.id, id));
  }

  async byId(id: string): Promise<EventRow | null> {
    const [row] = await this.db.select().from(integrationEvents).where(eq(integrationEvents.id, id)).limit(1);
    return row ?? null;
  }

  /** Event visible to the caller (brand users: their own brand only). */
  async load(p: Principal, id: string): Promise<EventRow> {
    const scope = brandScope(p);
    const row = await this.byId(id);
    if (!row || (scope && row.brandId !== scope)) throw notFound('Integration event', id);
    return row;
  }

  // ------------------------------------------------------------------ reads

  async list(p: Principal, q: IntegrationEventsQueryDto) {
    const scope = brandScope(p);
    const conds: SQL[] = [];
    if (scope) conds.push(eq(integrationEvents.brandId, scope));
    else if (q.brandId) conds.push(eq(integrationEvents.brandId, q.brandId));
    if (q.connectionId) conds.push(eq(integrationEvents.connectionId, q.connectionId));
    if (q.direction) conds.push(eq(integrationEvents.direction, q.direction));
    if (q.outcome) conds.push(inArray(integrationEvents.outcome, q.outcome.split(',').map((s) => s.trim()).filter(Boolean) as EventOutcome[]));
    if (q.attention) conds.push(inArray(integrationEvents.outcome, ATTENTION), isNull(integrationEvents.resolvedAt));
    if (q.provider) conds.push(eq(integrationConnections.provider, q.provider));
    if (q.from) conds.push(gte(integrationEvents.createdAt, new Date(q.from)));
    if (q.to) conds.push(lte(integrationEvents.createdAt, new Date(q.to)));
    if (q.q) {
      const term = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      conds.push(or(like(integrationEvents.reference, term), like(integrationEvents.externalId, term), like(integrationEvents.trackingNumber, term), like(integrationEvents.reason, term))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const base = () =>
      this.db
        .select({ e: integrationEvents, provider: integrationConnections.provider, shopDomain: integrationConnections.shopDomain, brandName: brands.name })
        .from(integrationEvents)
        .innerJoin(integrationConnections, eq(integrationConnections.id, integrationEvents.connectionId))
        .innerJoin(brands, eq(brands.id, integrationEvents.brandId));
    const [rows, [{ n }]] = await Promise.all([
      base().where(where).orderBy(desc(integrationEvents.createdAt), desc(integrationEvents.id)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(integrationEvents).innerJoin(integrationConnections, eq(integrationConnections.id, integrationEvents.connectionId)).where(where),
    ]);
    return paginate(rows.map((r) => ({ ...presentEvent(r.e, false), provider: r.provider, shopDomain: r.shopDomain, brandName: r.brandName })), Number(n), q);
  }

  async get(p: Principal, id: string) {
    const row = await this.load(p, id);
    return presentEvent(row, true);
  }

  /** Counts for the last 7 days + what needs attention, per connection. */
  async health(connectionIds: string[]): Promise<Map<string, ConnectionHealth>> {
    const out = new Map<string, ConnectionHealth>();
    for (const id of connectionIds) out.set(id, emptyHealth());
    if (!connectionIds.length) return out;
    const since = new Date(Date.now() - 7 * 86_400_000);
    const [recent, attention, pending] = await Promise.all([
      this.db
        .select({ connectionId: integrationEvents.connectionId, direction: integrationEvents.direction, outcome: integrationEvents.outcome, n: count(), last: max(integrationEvents.createdAt) })
        .from(integrationEvents)
        .where(and(inArray(integrationEvents.connectionId, connectionIds), gte(integrationEvents.createdAt, since)))
        .groupBy(integrationEvents.connectionId, integrationEvents.direction, integrationEvents.outcome),
      this.db
        .select({ connectionId: integrationEvents.connectionId, n: count() })
        .from(integrationEvents)
        .where(and(inArray(integrationEvents.connectionId, connectionIds), inArray(integrationEvents.outcome, ATTENTION), isNull(integrationEvents.resolvedAt)))
        .groupBy(integrationEvents.connectionId),
      this.db
        .select({ connectionId: integrationEvents.connectionId, n: count() })
        .from(integrationEvents)
        .where(and(inArray(integrationEvents.connectionId, connectionIds), eq(integrationEvents.direction, 'OUTBOUND'), inArray(integrationEvents.outcome, ['PENDING', 'FAILED']), isNotNull(integrationEvents.nextAttemptAt)))
        .groupBy(integrationEvents.connectionId),
    ]);
    for (const r of recent) {
      const h = out.get(r.connectionId)!;
      const side = r.direction === 'INBOUND' ? h.inbound : h.outbound;
      side[r.outcome] = Number(r.n);
      const last = r.last ? new Date(r.last as unknown as string | Date) : null;
      const key = r.direction === 'INBOUND' ? 'lastInboundAt' : 'lastOutboundAt';
      if (last && (!h[key] || last > h[key]!)) h[key] = last;
    }
    for (const r of attention) out.get(r.connectionId)!.attention = Number(r.n);
    for (const r of pending) out.get(r.connectionId)!.retrying = Number(r.n);
    return out;
  }

  // ------------------------------------------------------------------ retention

  /**
   * Keeps the table bounded: rows older than EVENT_RETENTION_DAYS are deleted,
   * and stored payloads are dropped after PAYLOAD_RETENTION_DAYS once the event
   * needs no action (settled outcome, or resolved by a later replay).
   */
  async prune(now: Date = new Date()): Promise<{ deleted: number; payloadsDropped: number }> {
    const deleteBefore = new Date(now.getTime() - EVENT_RETENTION_DAYS * 86_400_000);
    const payloadBefore = new Date(now.getTime() - PAYLOAD_RETENTION_DAYS * 86_400_000);
    const [del] = (await this.db.delete(integrationEvents).where(lt(integrationEvents.createdAt, deleteBefore))) as unknown as [{ affectedRows: number }];
    const [upd] = (await this.db
      .update(integrationEvents)
      .set({ payload: null, replayable: false, payloadBytes: 0 })
      .where(and(lt(integrationEvents.createdAt, payloadBefore), isNotNull(integrationEvents.payload), or(inArray(integrationEvents.outcome, SETTLED), isNotNull(integrationEvents.resolvedAt))))) as unknown as [{ affectedRows: number }];
    return { deleted: del.affectedRows, payloadsDropped: upd.affectedRows };
  }
}

export interface ConnectionHealth {
  /** Unresolved rejected / failed events (any age within retention). */
  attention: number;
  /** Outbound syncs waiting for a retry. */
  retrying: number;
  lastInboundAt: Date | null;
  lastOutboundAt: Date | null;
  /** Events of the last 7 days by outcome. */
  inbound: Partial<Record<EventOutcome, number>>;
  outbound: Partial<Record<EventOutcome, number>>;
}

const emptyHealth = (): ConnectionHealth => ({ attention: 0, retrying: 0, lastInboundAt: null, lastOutboundAt: null, inbound: {}, outbound: {} });

export function presentEvent(e: EventRow, withPayload: boolean) {
  return {
    id: e.id,
    connectionId: e.connectionId,
    brandId: e.brandId,
    direction: e.direction,
    kind: e.kind,
    topic: e.topic,
    origin: e.origin,
    externalId: e.externalId,
    reference: e.reference,
    outcome: e.outcome,
    reason: e.reason,
    orderId: e.orderId,
    trackingNumber: e.trackingNumber,
    hasPayload: e.payload !== null && e.payload !== undefined,
    payloadBytes: e.payloadBytes,
    replayable: e.replayable && !e.resolvedAt,
    replayOfId: e.replayOfId,
    replayedAt: e.replayedAt,
    resolvedAt: e.resolvedAt,
    attempts: e.attempts,
    nextAttemptAt: e.nextAttemptAt,
    httpStatus: e.httpStatus,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    ...(withPayload ? { payload: e.payload ?? null } : {}),
  };
}

function isDuplicateKey(err: unknown): boolean {
  let cur = err as { code?: string; cause?: unknown } | undefined;
  for (let i = 0; i < 4 && cur; i++) {
    if (cur.code === 'ER_DUP_ENTRY') return true;
    cur = cur.cause as typeof cur;
  }
  return false;
}
