import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { integrationConnections, orders } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { JobsService } from '../../core/jobs.service';
import { DomainError } from '../../common/errors';
import { mapWithBudget } from '../notifications/providers/http';
import { capabilitiesOf, withDefaultSettings, type ShopifyOrder, type WooOrder } from './connectors';
import { IntegrationEventsService } from './integration-events.service';
import { IntegrationsService, type InboundResult, type StoredInbound } from './integrations.service';
import { StoreApiError, StoreClientsService, storeLabel, type ConnectionRow } from './store-clients.service';
import { storeProblem } from './store-webhooks.service';

export interface ImportSummary {
  days: number;
  /** Store orders looked at. */
  fetched: number;
  created: number;
  /** Already imported earlier (by a webhook or a previous pull). */
  duplicates: number;
  /** Not imported on purpose: import rules, already shipped in the store, cancelled before import … */
  skipped: number;
  /** Could not be imported (bad phone, zone not served …) — see the event log. */
  rejected: number;
  cancelled: number;
  failed: number;
  /** The pull stopped early (time, size or the store's rate limit); running it again continues safely. */
  truncated: boolean;
  message: string;
}

interface RunOptions {
  since: Date;
  days: number;
  origin: 'IMPORT' | 'RECONCILE';
  maxOrders: number;
  budgetMs: number;
}

/** GoTurtle states in which a store-side cancellation can still cancel the shipment. */
const CANCELLABLE = ['CREATED', 'PICKUP_ASSIGNED'];
const RECONCILE_EVERY_SECONDS = 30 * 60;
const RECONCILE_WINDOW_MS = 2 * 86_400_000;
const RECONCILE_ERROR_PREFIX = 'Order check';

/**
 * Pulls recent orders from the store API (Shopify, WooCommerce): on demand
 * ("import the last N days") and periodically, to catch webhooks that never
 * arrived. Every order goes through the same idempotent import path as a
 * webhook, so pulled and pushed orders can never double up, and the
 * connection's import rules apply. Bounded in time, pages and orders.
 */
@Injectable()
export class StoreImportService implements OnModuleInit {
  private readonly log = new Logger('StoreImport');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly integrations: IntegrationsService,
    private readonly events: IntegrationEventsService,
    private readonly clients: StoreClientsService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'integrations.reconcile', everySeconds: RECONCILE_EVERY_SECONDS, timeoutSeconds: 110, run: () => this.reconcileDue() });
  }

  /** "Import now": store orders created in the last `days` days. */
  async importRecent(c: ConnectionRow, days: number): Promise<ImportSummary> {
    if (!capabilitiesOf(c.provider).importOrders) throw new DomainError('IMPORT_NOT_SUPPORTED', `Pulling orders from ${storeLabel(c.provider)} is not available; orders arrive through its webhook`, HttpStatus.BAD_REQUEST);
    if (!this.clients.hasApiCredentials(c)) throw new DomainError('CREDENTIALS_MISSING', this.clients.missingCredentialsMessage(c.provider), HttpStatus.BAD_REQUEST);
    const { summary, error } = await this.run(c, { since: new Date(Date.now() - days * 86_400_000), days, origin: 'IMPORT', maxOrders: 500, budgetMs: 45_000 });
    if (error && !summary.fetched) throw storeProblem(error);
    return summary;
  }

  /** Job: connections with reconciliation on, least recently checked first. */
  async reconcileDue(): Promise<string> {
    const candidates = await this.db
      .select()
      .from(integrationConnections)
      .where(and(inArray(integrationConnections.provider, ['SHOPIFY', 'WOOCOMMERCE']), inArray(integrationConnections.status, ['ACTIVE', 'ERROR'])))
      .orderBy(asc(integrationConnections.lastReconcileAt))
      .limit(60);
    const dueBefore = Date.now() - (RECONCILE_EVERY_SECONDS - 60) * 1000;
    const due = candidates
      .filter((c) => withDefaultSettings(c.settings, c.provider).reconcile && this.clients.hasApiCredentials(c) && (!c.lastReconcileAt || c.lastReconcileAt.getTime() <= dueBefore))
      .slice(0, 25);
    if (!due.length) return 'idle';
    let created = 0;
    let problems = 0;
    const leftover = await mapWithBudget(due, { concurrency: 3, budgetMs: 75_000 }, async (c) => {
      try {
        // Never reach back before the connection existed: that is what "import now" is for.
        const since = new Date(Math.max(Date.now() - RECONCILE_WINDOW_MS, c.createdAt.getTime()));
        const { summary, error } = await this.run(c, { since, days: 2, origin: 'RECONCILE', maxOrders: 150, budgetMs: 20_000 });
        created += summary.created;
        if (error || summary.rejected || summary.failed) problems++;
      } catch (err) {
        problems++;
        this.log.error(`reconcile of ${c.provider} ${c.shopDomain} crashed: ${err instanceof Error ? err.message : err}`);
      }
    });
    return `checked ${due.length - leftover.length}, imported ${created}, with problems ${problems}${leftover.length ? `, deferred ${leftover.length}` : ''}`;
  }

  private async run(c: ConnectionRow, opts: RunOptions): Promise<{ summary: ImportSummary; error: unknown }> {
    const s: ImportSummary = { days: opts.days, fetched: 0, created: 0, duplicates: 0, skipped: 0, rejected: 0, cancelled: 0, failed: 0, truncated: false, message: '' };
    const deadline = Date.now() + opts.budgetMs;
    const out = () => Date.now() >= deadline || s.fetched >= opts.maxOrders;
    let error: unknown = null;
    try {
      if (c.provider === 'SHOPIFY') await this.pullShopify(c, opts, s, out);
      else await this.pullWoo(c, opts, s, out);
    } catch (err) {
      error = err;
      s.truncated = true;
    }
    if (out()) s.truncated = true;
    await this.db.update(integrationConnections).set({ lastReconcileAt: new Date() }).where(eq(integrationConnections.id, c.id));

    const counts = [
      `${s.created} imported`, `${s.duplicates} already here`,
      ...(s.cancelled ? [`${s.cancelled} cancelled`] : []), ...(s.skipped ? [`${s.skipped} skipped`] : []),
      ...(s.rejected ? [`${s.rejected} need attention`] : []), ...(s.failed ? [`${s.failed} failed`] : []),
    ].join(', ');
    const problem = error ? (error instanceof Error ? error.message : String(error)) : null;
    s.message = `Checked ${s.fetched} store order${s.fetched === 1 ? '' : 's'} from the last ${opts.days} day${opts.days === 1 ? '' : 's'}: ${counts}.`
      + (problem ? ` Stopped early: ${problem}` : s.truncated ? ' Stopped early to stay within limits; run it again to continue.' : '');

    const base = { connection: c, direction: 'INBOUND' as const, kind: 'import.run', origin: opts.origin };
    if (problem) await this.events.record({ ...base, outcome: 'FAILED', reason: s.fetched ? s.message : `Could not read orders from ${storeLabel(c.provider)}: ${problem}`, httpStatus: error instanceof StoreApiError ? error.status : null, coalesce: true });
    // A quiet periodic check is not worth a log line; one that did something is.
    else if (opts.origin === 'IMPORT' || s.created || s.cancelled || s.rejected || s.failed) await this.events.record({ ...base, outcome: 'SYNCED', reason: s.message });

    if (opts.origin === 'RECONCILE') {
      // A store that keeps refusing us (revoked token …) should be visible on the connection, not only in the log.
      if (error instanceof StoreApiError && !error.transient) {
        await this.db.update(integrationConnections).set({ status: 'ERROR', lastError: `${RECONCILE_ERROR_PREFIX} failed: ${problem}`.slice(0, 1000) }).where(eq(integrationConnections.id, c.id));
      } else if (!error && c.lastError?.startsWith(RECONCILE_ERROR_PREFIX)) {
        await this.db.update(integrationConnections).set({ lastError: null, ...(c.status === 'ERROR' ? { status: 'ACTIVE' as const } : {}) }).where(eq(integrationConnections.id, c.id));
      }
    }
    return { summary: s, error };
  }

  // ------------------------------------------------------------------ Shopify

  private async pullShopify(c: ConnectionRow, opts: RunOptions, s: ImportSummary, out: () => boolean) {
    let next: string | null = `/orders.json?status=any&limit=100&created_at_min=${encodeURIComponent(opts.since.toISOString())}`;
    for (let page = 0; next && page < 10 && !out(); page++) {
      const res = await this.clients.shopify(c, next, { timeoutMs: 15_000 });
      const list = (res.json as { orders?: ShopifyOrder[] } | null)?.orders ?? [];
      const known = await this.known(c.brandId, list.map((o) => String(o.id)));
      for (const o of list) {
        if (out()) break;
        s.fetched++;
        const id = String(o.id);
        const state = known.get(id);
        if (o.cancelled_at) {
          if (state && CANCELLABLE.includes(state)) this.tally(s, await this.feed(c, { headers: { 'x-shopify-topic': 'orders/cancelled' }, body: o }, opts));
          else s.skipped++;
        } else if (state) s.duplicates++;
        else if (o.fulfillment_status === 'fulfilled') s.skipped++; // already shipped some other way
        else this.tally(s, await this.feed(c, { headers: { 'x-shopify-topic': 'orders/create' }, body: o }, opts));
      }
      next = nextLink(res.headers.get('link'));
    }
    if (next) s.truncated = true;
  }

  // ------------------------------------------------------------------ WooCommerce

  private async pullWoo(c: ConnectionRow, opts: RunOptions, s: ImportSummary, out: () => boolean) {
    const wanted = withDefaultSettings(c.settings, c.provider).importRules.statuses;
    // The statuses the webhook path imports, then cancellations of orders we already have.
    const statuses = [...(wanted.length ? wanted : ['processing', 'on-hold']), 'cancelled'];
    const after = opts.since.toISOString().slice(0, 19);
    for (const status of [...new Set(statuses)]) {
      for (let page = 1; page <= 6 && !out(); page++) {
        const res = await this.clients.woo(c, `/orders?status=${encodeURIComponent(status)}&after=${encodeURIComponent(after)}&dates_are_gmt=true&per_page=50&page=${page}&orderby=date&order=desc`, { timeoutMs: 15_000 });
        const list = Array.isArray(res.json) ? (res.json as WooOrder[]) : [];
        const known = await this.known(c.brandId, list.map((o) => String(o.id)));
        for (const o of list) {
          if (out()) break;
          s.fetched++;
          const state = known.get(String(o.id));
          if (o.status === 'cancelled') {
            if (state && CANCELLABLE.includes(state)) this.tally(s, await this.feed(c, { headers: { 'x-wc-webhook-topic': 'order.updated' }, body: o }, opts));
            else s.skipped++;
          } else if (state) s.duplicates++;
          else this.tally(s, await this.feed(c, { headers: { 'x-wc-webhook-topic': 'order.updated' }, body: o }, opts));
        }
        const pages = Number(res.headers.get('x-wp-totalpages'));
        if (list.length < 50 || (Number.isFinite(pages) && pages > 0 && page >= pages)) break;
        if (page === 6) s.truncated = true;
      }
    }
  }

  // ------------------------------------------------------------------ shared

  /** GoTurtle status of the store orders that already have a shipment (one query per page). */
  private async known(brandId: string, externalIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!externalIds.length) return out;
    const rows = await this.db.select({ externalId: orders.externalId, status: orders.status }).from(orders).where(and(eq(orders.brandId, brandId), inArray(orders.externalId, externalIds)));
    for (const r of rows) if (r.externalId) out.set(r.externalId, r.status);
    return out;
  }

  private async feed(c: ConnectionRow, stored: StoredInbound, opts: RunOptions): Promise<InboundResult | null> {
    try {
      return await this.integrations.process(c, stored, { origin: opts.origin, replayOfId: null, quietDuplicates: true });
    } catch (err) {
      this.log.warn(`${c.provider} ${c.shopDomain}: pulled order could not be processed: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }

  private tally(s: ImportSummary, r: InboundResult | null) {
    if (!r) s.failed++;
    else if (r.action === 'created') s.created++;
    else if (r.action === 'duplicate') s.duplicates++;
    else if (r.action === 'cancelled') s.cancelled++;
    else if (r.action === 'rejected') s.rejected++;
    else s.skipped++;
  }
}

/** The `rel="next"` URL of a Shopify `Link` header (cursor pagination), if any. */
export function nextLink(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/i.exec(part);
    if (m) return m[1];
  }
  return null;
}
