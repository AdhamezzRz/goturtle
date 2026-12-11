import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { integrationConnections, integrationEvents, orders } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { JobsService } from '../../core/jobs.service';
import type { OrderStatusChangedEvent } from '../../core/events';
import { DomainError } from '../../common/errors';
import { config } from '../../config';
import { mapWithBudget } from '../notifications/providers/http';
import { SYNC_EVENTS, capabilitiesOf, withDefaultSettings, type SyncEvent } from './connectors';
import { IntegrationEventsService, presentEvent, type EventRow } from './integration-events.service';
import { StoreApiError, StoreClientsService, storeLabel, type ConnectionRow } from './store-clients.service';

/** Same schedule as outgoing brand webhooks: 1 m, 5 m, 15 m, 1 h, 3 h, 6 h, 12 h, 24 h. */
export const SYNC_BACKOFF_SECONDS = [60, 300, 900, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 24 * 3600];
export const MAX_SYNC_ATTEMPTS = SYNC_BACKOFF_SECONDS.length + 1;
const BATCH = 40;
const LEASE_MS = 5 * 60_000;
const JOB_BUDGET_MS = 60_000;

/** How a connection error left by a failed status update starts (so a later successful update may clear it, and only it). */
const SYNC_ERROR_PREFIX = 'Status update';

const CONNECTOR_SOURCES = ['SHOPIFY', 'WOOCOMMERCE', 'SALLA', 'ZID', 'YOUCAN', 'EASYORDERS'];

/** What is stored on an OUTBOUND status.sync event (enough to run it again). */
interface SyncPayload {
  orderId: string;
  status: SyncEvent;
  /** The store-side action chosen in the connection's mapping at the time. */
  action: string;
  storeOrderId: string;
  trackingNumber: string;
  notifyCustomer: boolean;
}

interface SyncDone {
  /** SYNCED: the store was updated. SKIPPED: nothing to do (already in that state …). */
  outcome: 'SYNCED' | 'SKIPPED';
  detail: string;
  httpStatus?: number | null;
}

type OrderRef = { id: string; brandId: string; source: string; externalId: string | null; trackingNumber: string; brandReference: string | null; metadata: Record<string, unknown> | null };

/**
 * Shipment progress → the store (tracking number + link, store-side status).
 *
 * Every push is an OUTBOUND row in the connection's event log, which is also
 * the retry queue: transient failures (network, 429, 5xx) are retried with
 * backoff by the `integrations.sync` job; permanent ones (bad token, missing
 * permission) are marked FAILED for the merchant to see. Nothing here ever
 * throws into the order workflow.
 */
@Injectable()
export class StoreSyncService implements OnModuleInit {
  private readonly log = new Logger('StoreSync');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly events: IntegrationEventsService,
    private readonly clients: StoreClientsService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'integrations.sync', everySeconds: 60, timeoutSeconds: 100, run: () => this.processDue() });
  }

  static trackingUrl(trackingNumber: string) {
    return `${config.appUrl}/t/${trackingNumber}`;
  }

  // ------------------------------------------------------------------ enqueue

  /** Called for every order status change. Decides whether the store should hear about it, queues it and tries once. */
  async onStatusChanged(e: OrderStatusChangedEvent): Promise<'ignored' | EventRow['outcome']> {
    if (!(SYNC_EVENTS as readonly string[]).includes(e.to)) return 'ignored';
    const [o] = await this.db
      .select({ id: orders.id, brandId: orders.brandId, source: orders.source, externalId: orders.externalId, trackingNumber: orders.trackingNumber, brandReference: orders.brandReference, metadata: orders.metadata })
      .from(orders)
      .where(eq(orders.id, e.orderId))
      .limit(1);
    if (!o || !o.externalId || !CONNECTOR_SOURCES.includes(o.source)) return 'ignored';
    const c = await this.connectionOf(o as OrderRef);
    if (!c || c.status === 'PAUSED' || !capabilitiesOf(c.provider).syncBack) return 'ignored';
    const settings = withDefaultSettings(c.settings, c.provider);
    const status = e.to as SyncEvent;
    const action = settings.syncBack.enabled ? settings.syncBack.map[status] : '';
    if (!action) return 'ignored';
    // The store cancelled it itself: telling it again would only echo.
    if (status === 'CANCELLED' && e.actorType === 'INTEGRATION') return 'ignored';
    // Connections that only receive webhooks (no API credentials saved) have nothing to push with.
    if (!this.clients.hasApiCredentials(c)) return 'ignored';

    const payload: SyncPayload = { orderId: o.id, status, action, storeOrderId: storeOrderId(o.externalId), trackingNumber: o.trackingNumber, notifyCustomer: settings.syncBack.notifyCustomer };
    const at = e.at instanceof Date ? e.at : new Date(e.at ?? Date.now());
    const recorded = await this.events.record({
      connection: c, direction: 'OUTBOUND', kind: 'status.sync', topic: status, origin: 'SYSTEM', outcome: 'PENDING', externalId: o.externalId, reference: o.brandReference,
      orderId: o.id, trackingNumber: o.trackingNumber, payload: payload as unknown as Record<string, unknown>, replayable: true, attempts: 0, nextAttemptAt: new Date(Date.now() + LEASE_MS),
      dedupeKey: `sync:${o.id}:${status}:${at.getTime()}`,
    });
    if (!recorded.id) return 'ignored'; // already queued for this exact change
    const row = await this.events.byId(recorded.id);
    return row ? this.attempt(row, c) : 'ignored';
  }

  private async connectionOf(o: OrderRef): Promise<ConnectionRow | null> {
    const meta = (o.metadata?.integration ?? null) as { connectionId?: string } | null;
    const [c] = await this.db
      .select()
      .from(integrationConnections)
      .where(meta?.connectionId ? eq(integrationConnections.id, meta.connectionId) : and(eq(integrationConnections.brandId, o.brandId), eq(integrationConnections.provider, o.source as ConnectionRow['provider'])))
      .limit(1);
    return c && c.brandId === o.brandId && c.provider === o.source ? c : null;
  }

  // ------------------------------------------------------------------ deliver

  /** Job: retry queued pushes that are due. */
  async processDue(): Promise<string> {
    const now = new Date();
    const due = await this.db
      .select({ id: integrationEvents.id })
      .from(integrationEvents)
      .where(and(eq(integrationEvents.outcome, 'PENDING'), eq(integrationEvents.direction, 'OUTBOUND'), lte(integrationEvents.nextAttemptAt, now)))
      .orderBy(asc(integrationEvents.nextAttemptAt))
      .limit(BATCH);
    if (!due.length) return 'idle';
    // Lease the batch (unique lease time) so an overlapping runner cannot pick the same rows.
    const leaseUntil = new Date(now.getTime() + LEASE_MS + Math.floor(Math.random() * 1000));
    const ids = due.map((d) => d.id);
    await this.db.update(integrationEvents).set({ nextAttemptAt: leaseUntil }).where(and(inArray(integrationEvents.id, ids), eq(integrationEvents.outcome, 'PENDING'), lte(integrationEvents.nextAttemptAt, now)));
    const leased = await this.db.select().from(integrationEvents).where(and(inArray(integrationEvents.id, ids), eq(integrationEvents.nextAttemptAt, leaseUntil)));
    const tally: Record<string, number> = {};
    const leftover = await mapWithBudget(leased, { concurrency: 4, budgetMs: JOB_BUDGET_MS }, async (row) => {
      const outcome = await this.attempt(row).catch((err) => {
        this.log.error(`sync ${row.id} crashed: ${err instanceof Error ? err.message : err}`);
        return 'FAILED' as const;
      });
      tally[outcome] = (tally[outcome] ?? 0) + 1;
    });
    if (leftover.length) {
      await this.db.update(integrationEvents).set({ nextAttemptAt: new Date() }).where(and(inArray(integrationEvents.id, leftover.map((l) => l.id)), eq(integrationEvents.nextAttemptAt, leaseUntil)));
    }
    const summary = Object.entries(tally).map(([k, v]) => `${k.toLowerCase()} ${v}`).join(', ');
    return `${summary || 'nothing'}${leftover.length ? `, deferred ${leftover.length}` : ''}`;
  }

  /** One push + bookkeeping. Never throws for store problems. */
  async attempt(row: EventRow, connection?: ConnectionRow): Promise<EventRow['outcome']> {
    const p = row.payload as unknown as SyncPayload | null;
    const [c] = connection ? [connection] : await this.db.select().from(integrationConnections).where(eq(integrationConnections.id, row.connectionId)).limit(1);
    const finish = async (outcome: EventRow['outcome'], reason: string | null, extra: Partial<typeof integrationEvents.$inferInsert> = {}) => {
      await this.events.update(row.id, { outcome, reason: reason ? reason.slice(0, 1000) : null, nextAttemptAt: null, ...extra });
      return outcome;
    };
    if (!c || !p) return finish('FAILED', 'The data needed to send this update is no longer stored');
    if (c.status === 'PAUSED') return finish('SKIPPED', 'Connection is paused');
    // A newer update for the same order already reached the store: sending this one now would move the store backwards.
    const [newer] = await this.db
      .select({ id: integrationEvents.id })
      .from(integrationEvents)
      .where(and(eq(integrationEvents.connectionId, c.id), eq(integrationEvents.kind, 'status.sync'), eq(integrationEvents.orderId, p.orderId), eq(integrationEvents.outcome, 'SYNCED'), gt(integrationEvents.createdAt, row.createdAt)))
      .limit(1);
    if (newer) return finish('SKIPPED', 'A newer update for this order was already sent');

    const attempts = row.attempts + 1;
    try {
      const done = await this.push(c, p);
      await this.db.update(integrationConnections).set({ lastSyncAt: new Date() }).where(eq(integrationConnections.id, c.id));
      if (done.outcome === 'SYNCED') await this.clearSyncError(c);
      return finish(done.outcome, done.detail, { attempts, httpStatus: done.httpStatus ?? null });
    } catch (err) {
      const api = err instanceof StoreApiError ? err : null;
      const message = err instanceof Error ? err.message : String(err);
      const transient = api ? api.transient : true;
      if (transient && attempts < MAX_SYNC_ATTEMPTS) {
        const wait = Math.max(SYNC_BACKOFF_SECONDS[attempts - 1] ?? SYNC_BACKOFF_SECONDS.at(-1)!, api?.retryAfterSeconds ?? 0);
        await this.events.update(row.id, { outcome: 'PENDING', attempts, reason: `${message} — will try again`.slice(0, 1000), httpStatus: api?.status ?? null, nextAttemptAt: new Date(Date.now() + wait * 1000) });
        return 'PENDING';
      }
      this.log.warn(`${c.provider} ${c.shopDomain}: ${p.status} for ${row.reference ?? p.trackingNumber} not sent: ${message}`);
      const label = `${SYNC_ERROR_PREFIX} for ${row.reference ?? p.trackingNumber} failed: ${message}`;
      await this.db.update(integrationConnections).set({ status: 'ERROR', lastError: label.slice(0, 1000) }).where(eq(integrationConnections.id, c.id)).catch(() => undefined);
      return finish('FAILED', transient ? `${message} — gave up after ${attempts} attempts` : message, { attempts, httpStatus: api?.status ?? null });
    }
  }

  /** A sync that works again clears the error an earlier sync left on the connection (inbound errors are left alone). */
  private async clearSyncError(c: ConnectionRow) {
    if (!c.lastError?.startsWith(SYNC_ERROR_PREFIX)) return;
    await this.db.update(integrationConnections).set({ lastError: null, ...(c.status === 'ERROR' ? { status: 'ACTIVE' as const } : {}) }).where(eq(integrationConnections.id, c.id));
  }

  /** "Try again" on an outbound event from the log. */
  async retry(e: EventRow) {
    if (e.direction !== 'OUTBOUND' || e.kind !== 'status.sync') throw new DomainError('NOT_REPLAYABLE', 'This event cannot be sent again', HttpStatus.CONFLICT);
    if (!e.payload) throw new DomainError('NOT_REPLAYABLE', 'The data of this event is no longer stored, so it cannot be sent again', HttpStatus.CONFLICT);
    if (e.outcome === 'SYNCED') throw new DomainError('NOT_REPLAYABLE', 'This update already reached the store', HttpStatus.CONFLICT);
    await this.events.update(e.id, { outcome: 'PENDING', attempts: 0, nextAttemptAt: new Date(Date.now() + LEASE_MS), replayedAt: new Date() });
    const fresh = (await this.events.byId(e.id))!;
    const outcome = await this.attempt(fresh);
    const after = (await this.events.byId(e.id))!;
    return { result: { ok: outcome === 'SYNCED' || outcome === 'SKIPPED', action: outcome.toLowerCase(), reason: after.reason ?? undefined }, event: presentEvent(after, false) };
  }

  // ------------------------------------------------------------------ per platform

  private push(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    switch (c.provider) {
      case 'SHOPIFY': return this.pushShopify(c, p);
      case 'WOOCOMMERCE': return this.pushWoo(c, p);
      case 'SALLA': return this.pushSalla(c, p);
      case 'ZID': return this.pushZid(c, p);
      case 'YOUCAN': return this.pushYouCan(c, p);
      case 'EASYORDERS': return this.pushEasyOrders(c, p);
      default: throw new StoreApiError(`Status updates to ${storeLabel(c.provider)} are not available`, false);
    }
  }

  /**
   * Shopify: make sure the order has a fulfillment carrying our tracking
   * number and link (fulfillment-orders API), then — for every action except
   * `fulfill` — post a fulfillment event with the shipment status.
   */
  private async pushShopify(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    const orderPath = `/orders/${encodeURIComponent(p.storeOrderId)}`;
    const listed = await this.clients.shopify(c, `${orderPath}/fulfillments.json`);
    const all = (listed.json as { fulfillments?: Array<{ id: number | string; status?: string; tracking_number?: string | null; shipment_status?: string | null }> } | null)?.fulfillments ?? [];
    let mine = all.find((f) => f.tracking_number === p.trackingNumber && f.status !== 'cancelled') ?? null;
    let created = false;
    if (!mine) {
      const fo = await this.clients.shopify(c, `${orderPath}/fulfillment_orders.json`);
      const open = ((fo.json as { fulfillment_orders?: Array<{ id: number | string; status: string }> } | null)?.fulfillment_orders ?? []).filter((f) => ['open', 'in_progress', 'scheduled'].includes(f.status));
      if (!open.length) return { outcome: 'SKIPPED', detail: 'The order is already fulfilled in Shopify (not by GoTurtle), so nothing was changed' };
      const res = await this.clients.shopify(c, '/fulfillments.json', {
        method: 'POST',
        body: {
          fulfillment: {
            line_items_by_fulfillment_order: open.map((f) => ({ fulfillment_order_id: f.id })),
            tracking_info: { company: 'GoTurtle', number: p.trackingNumber, url: StoreSyncService.trackingUrl(p.trackingNumber) },
            notify_customer: p.notifyCustomer,
          },
        },
      });
      const f = (res.json as { fulfillment?: { id?: number | string; shipment_status?: string | null } } | null)?.fulfillment;
      if (f?.id === undefined || f?.id === null) throw new StoreApiError('Shopify did not return the new fulfillment', false);
      mine = { id: f.id, shipment_status: f.shipment_status ?? null, tracking_number: p.trackingNumber };
      created = true;
    }
    if (p.action === 'fulfill') {
      return created ? { outcome: 'SYNCED', detail: 'Order fulfilled in Shopify with the tracking number and link', httpStatus: 201 } : { outcome: 'SKIPPED', detail: 'The order already carries this tracking number in Shopify' };
    }
    if (mine.shipment_status === p.action) return { outcome: created ? 'SYNCED' : 'SKIPPED', detail: `Shopify already shows this shipment as ${p.action}` };
    const ev = await this.clients.shopify(c, `${orderPath}/fulfillments/${encodeURIComponent(String(mine.id))}/events.json`, { method: 'POST', body: { event: { status: p.action } } });
    return { outcome: 'SYNCED', detail: `${created ? 'Order fulfilled with tracking; s' : 'S'}hipment status set to ${p.action} in Shopify`, httpStatus: ev.status };
  }

  /** WooCommerce: an order note with the tracking link, and — unless the action is `note` — the order status plus tracking meta. */
  private async pushWoo(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    const path = `/orders/${encodeURIComponent(p.storeOrderId)}`;
    const url = StoreSyncService.trackingUrl(p.trackingNumber);
    const note = `GoTurtle: ${WOO_NOTE[p.status]} Tracking ${p.trackingNumber} — ${url}`;
    let changed = false;
    if (p.action !== 'note') {
      const current = await this.clients.woo(c, path);
      const status = (current.json as { status?: string } | null)?.status ?? null;
      if (status !== p.action) {
        await this.clients.woo(c, path, {
          method: 'PUT',
          body: { status: p.action, meta_data: [{ key: '_goturtle_tracking_number', value: p.trackingNumber }, { key: '_goturtle_tracking_url', value: url }] },
        });
        changed = true;
      }
    }
    const res = await this.clients.woo(c, `${path}/notes`, { method: 'POST', body: { note, customer_note: p.notifyCustomer } });
    return {
      outcome: 'SYNCED', httpStatus: res.status,
      detail: p.action === 'note' ? 'Order note with the tracking link added in WooCommerce' : changed ? `Order set to ${p.action} in WooCommerce, with a tracking note` : `Order was already ${p.action} in WooCommerce; tracking note added`,
    };
  }

  private async pushSalla(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    const res = await this.clients.salla(c, `/orders/${encodeURIComponent(p.storeOrderId)}/status`, {
      method: 'POST',
      body: { slug: p.action, note: `GoTurtle ${p.trackingNumber} — ${StoreSyncService.trackingUrl(p.trackingNumber)}`, ...(p.notifyCustomer ? { send_status_sms: true } : {}) },
    });
    return { outcome: 'SYNCED', detail: `Order status set to ${p.action} in Salla`, httpStatus: res.status };
  }

  private async pushZid(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    const res = await this.clients.zid(c, `/managers/store/orders/${encodeURIComponent(p.storeOrderId)}/change-order-status`, {
      method: 'POST',
      body: { order_status: p.action, tracking_number: p.trackingNumber, tracking_url: StoreSyncService.trackingUrl(p.trackingNumber) },
    });
    return { outcome: 'SYNCED', detail: `Order status set to ${p.action} in Zid, with the tracking number and link`, httpStatus: res.status };
  }

  private async pushYouCan(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    const res = await this.clients.youcan(c, `/orders/${encodeURIComponent(p.storeOrderId)}/fulfill`, {
      method: 'PUT', allow: [422],
      body: { tracking_number: p.trackingNumber, seller_note: `GoTurtle — ${StoreSyncService.trackingUrl(p.trackingNumber)}` },
    });
    if (res.status === 422) {
      if (/ALREADY-FULFILLED/i.test(res.text)) return { outcome: 'SKIPPED', detail: 'The order is already fulfilled in YouCan', httpStatus: 422 };
      throw new StoreApiError(`YouCan answered 422: ${res.text.replace(/\s+/g, ' ').slice(0, 180) || 'no details'}`, false, 422);
    }
    return { outcome: 'SYNCED', detail: 'Order fulfilled in YouCan with the tracking number', httpStatus: res.status };
  }

  private async pushEasyOrders(c: ConnectionRow, p: SyncPayload): Promise<SyncDone> {
    const res = await this.clients.easyOrders(c, `/orders/${encodeURIComponent(p.storeOrderId)}/status`, { method: 'PATCH', body: { status: p.action } });
    return { outcome: 'SYNCED', detail: `Order status set to ${p.action} in EasyOrders`, httpStatus: res.status };
  }
}

const WOO_NOTE: Record<SyncEvent, string> = {
  PICKED_UP: 'picked up by the courier.',
  OUT_FOR_DELIVERY: 'out for delivery.',
  DELIVERED: 'delivered.',
  FAILED_ATTEMPT: 'delivery attempt failed; another attempt will be scheduled.',
  RETURNED: 'returned to the sender.',
  CANCELLED: 'shipment cancelled.',
};

/** Marketplace orders are stored as `salla:123`; the store only knows `123`. */
function storeOrderId(externalId: string): string {
  const i = externalId.indexOf(':');
  return i > 0 && /^[a-z]+$/.test(externalId.slice(0, i)) ? externalId.slice(i + 1) : externalId;
}
