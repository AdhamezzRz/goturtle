import { HttpStatus, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { integrationConnections } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { DomainError } from '../../common/errors';
import { config } from '../../config';
import { capabilitiesOf } from './connectors';
import { MARKETPLACE_META, isMarketplace } from './marketplaces';
import { IntegrationEventsService } from './integration-events.service';
import { StoreApiError, StoreClientsService, storeLabel, type ConnectionRow } from './store-clients.service';

/** Topics GoTurtle subscribes to when it registers the webhooks itself. */
export const AUTO_WEBHOOK_TOPICS: Record<string, string[]> = {
  SHOPIFY: ['orders/create', 'orders/cancelled', 'orders/paid'],
  WOOCOMMERCE: ['order.created', 'order.updated'],
};

export interface RemoteWebhookItem {
  id: string;
  topic: string;
  /** WooCommerce only: active / paused / disabled (WooCommerce disables a webhook after repeated failed deliveries). */
  status?: string | null;
}

interface RemoteWebhooksState {
  items: RemoteWebhookItem[];
  registeredAt: string | null;
  checkedAt: string | null;
}

export interface WebhookStatus {
  /** The platform lets GoTurtle register webhooks through its API. */
  supported: boolean;
  /** Every topic is registered (and, for WooCommerce, active). */
  registered: boolean;
  topics: Array<{ topic: string; registered: boolean; id: string | null; status: string | null }>;
  registeredAt: string | null;
  checkedAt: string | null;
  /** Why the automatic setup cannot run yet (missing credentials …), when it cannot. */
  blocker: string | null;
  /** Problem found the last time the store was asked. */
  problem: string | null;
}

/** Public address the store calls for this connection. */
export function webhookUrlOf(c: Pick<ConnectionRow, 'id' | 'provider'>): string {
  const slug = isMarketplace(c.provider) ? MARKETPLACE_META[c.provider].slug : c.provider === 'SHOPIFY' ? 'shopify' : c.provider === 'WOOCOMMERCE' ? 'woocommerce' : c.provider.toLowerCase();
  return `${config.appUrl}/api/v1/integrations/${slug}/${c.id}/orders`;
}

/**
 * One-click webhook setup: registers GoTurtle's receiver in the store through
 * the platform API (Shopify, WooCommerce), reports what is registered, and
 * removes it again. Copy-paste setup keeps working for every platform.
 */
@Injectable()
export class StoreWebhooksService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly clients: StoreClientsService,
    private readonly events: IntegrationEventsService,
  ) {}

  private state(c: ConnectionRow): RemoteWebhooksState {
    const s = (c.remoteWebhooks ?? {}) as Partial<RemoteWebhooksState>;
    return { items: Array.isArray(s.items) ? s.items : [], registeredAt: s.registeredAt ?? null, checkedAt: s.checkedAt ?? null };
  }

  /** Why automatic registration cannot run for this connection right now (null = it can). */
  blocker(c: ConnectionRow): string | null {
    if (!capabilitiesOf(c.provider).autoWebhooks) return `${storeLabel(c.provider)} webhooks are added by hand in the store dashboard`;
    if (!this.clients.hasApiCredentials(c)) return this.clients.missingCredentialsMessage(c.provider);
    if (c.provider === 'SHOPIFY') {
      const k = this.clients.credentials(c);
      // Shopify signs webhooks created through the API with the app's secret: without it we could not verify them.
      if (!k.clientSecret && !k.webhookSecret) return 'Add the app’s client secret (API secret key) first: Shopify signs the webhooks it sends with it';
    }
    return null;
  }

  /** What we believe is registered (no store call). */
  summary(c: ConnectionRow): WebhookStatus {
    return this.present(c, this.state(c), null);
  }

  /** Asks the store what is registered right now and remembers the answer. */
  async status(c: ConnectionRow): Promise<WebhookStatus> {
    const blocker = this.blocker(c);
    if (blocker) return this.present(c, this.state(c), null);
    try {
      const live = await this.listOurs(c);
      const state: RemoteWebhooksState = { items: live, registeredAt: live.length ? this.state(c).registeredAt ?? new Date().toISOString() : null, checkedAt: new Date().toISOString() };
      await this.save(c, state);
      return this.present(c, state, null);
    } catch (err) {
      return this.present(c, this.state(c), err instanceof Error ? err.message : String(err));
    }
  }

  /** Registers (or repairs) every topic. Safe to call again at any time. */
  async register(c: ConnectionRow): Promise<WebhookStatus> {
    const blocker = this.blocker(c);
    if (blocker) throw new DomainError('WEBHOOK_SETUP_UNAVAILABLE', blocker, HttpStatus.BAD_REQUEST);
    const url = webhookUrlOf(c);
    try {
      const existing = await this.listOurs(c);
      const items: RemoteWebhookItem[] = [];
      for (const topic of AUTO_WEBHOOK_TOPICS[c.provider]) {
        const found = existing.filter((w) => w.topic === topic);
        if (c.provider === 'SHOPIFY') {
          if (found.length) {
            items.push(found[0]);
            continue;
          }
          const res = await this.clients.shopify(c, '/webhooks.json', { method: 'POST', body: { webhook: { topic, address: url, format: 'json' } } });
          const id = (res.json as { webhook?: { id?: number | string } } | null)?.webhook?.id;
          if (id === undefined || id === null) throw new StoreApiError('Shopify did not return the new webhook', false);
          items.push({ id: String(id), topic });
        } else {
          // WooCommerce never shows a webhook's secret again, so an existing one is replaced to be sure it matches.
          for (const w of found) await this.clients.woo(c, `/webhooks/${encodeURIComponent(w.id)}?force=true`, { method: 'DELETE', allow: [404, 410] });
          const res = await this.clients.woo(c, '/webhooks', { method: 'POST', body: { name: `GoTurtle (${topic})`, topic, delivery_url: url, secret: c.inboundSecret, status: 'active' } });
          const w = (res.json ?? {}) as { id?: number | string; status?: string };
          if (w.id === undefined || w.id === null) throw new StoreApiError('WooCommerce did not return the new webhook', false);
          items.push({ id: String(w.id), topic, status: w.status ?? 'active' });
        }
      }
      const now = new Date().toISOString();
      const state: RemoteWebhooksState = { items, registeredAt: now, checkedAt: now };
      await this.save(c, state);
      await this.events.record({ connection: c, direction: 'OUTBOUND', kind: 'webhooks.register', origin: 'SYSTEM', outcome: 'SYNCED', reason: `Webhooks registered: ${items.map((i) => i.topic).join(', ')}` });
      return this.present(c, state, null);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.events.record({ connection: c, direction: 'OUTBOUND', kind: 'webhooks.register', origin: 'SYSTEM', outcome: 'FAILED', reason, httpStatus: err instanceof StoreApiError ? err.status : null, coalesce: true });
      throw storeProblem(err);
    }
  }

  /** Removes the webhooks GoTurtle registered. `bestEffort` swallows store errors (used when the connection is deleted). */
  async unregister(c: ConnectionRow, opts: { bestEffort?: boolean } = {}): Promise<WebhookStatus> {
    const blocker = this.blocker(c);
    const state = this.state(c);
    if (blocker) {
      if (opts.bestEffort) return this.present(c, state, null);
      throw new DomainError('WEBHOOK_SETUP_UNAVAILABLE', blocker, HttpStatus.BAD_REQUEST);
    }
    try {
      // Ask the store rather than trusting our copy, so webhooks registered by an earlier attempt are removed too.
      const ours = opts.bestEffort ? state.items : await this.listOurs(c);
      for (const w of ours) {
        if (c.provider === 'SHOPIFY') await this.clients.shopify(c, `/webhooks/${encodeURIComponent(w.id)}.json`, { method: 'DELETE', allow: [404], timeoutMs: opts.bestEffort ? 5000 : undefined });
        else await this.clients.woo(c, `/webhooks/${encodeURIComponent(w.id)}?force=true`, { method: 'DELETE', allow: [404, 410], timeoutMs: opts.bestEffort ? 5000 : undefined });
      }
    } catch (err) {
      if (!opts.bestEffort) throw storeProblem(err);
      return this.present(c, state, err instanceof Error ? err.message : String(err));
    }
    const cleared: RemoteWebhooksState = { items: [], registeredAt: null, checkedAt: new Date().toISOString() };
    if (!opts.bestEffort) {
      await this.save(c, cleared);
      await this.events.record({ connection: c, direction: 'OUTBOUND', kind: 'webhooks.remove', origin: 'SYSTEM', outcome: 'SYNCED', reason: 'Webhooks removed from the store' });
    }
    return this.present(c, cleared, null);
  }

  /** Webhooks in the store that point at this connection's receiver. */
  private async listOurs(c: ConnectionRow): Promise<RemoteWebhookItem[]> {
    const url = webhookUrlOf(c);
    const topics = AUTO_WEBHOOK_TOPICS[c.provider] ?? [];
    if (c.provider === 'SHOPIFY') {
      const res = await this.clients.shopify(c, '/webhooks.json');
      const list = (res.json as { webhooks?: Array<{ id: number | string; topic?: string; address?: string }> } | null)?.webhooks ?? [];
      return list.filter((w) => w.address === url && topics.includes(w.topic ?? '')).map((w) => ({ id: String(w.id), topic: w.topic! }));
    }
    const res = await this.clients.woo(c, '/webhooks?per_page=100');
    const list = Array.isArray(res.json) ? (res.json as Array<{ id: number | string; topic?: string; delivery_url?: string; status?: string }>) : [];
    return list.filter((w) => w.delivery_url === url && topics.includes(w.topic ?? '')).map((w) => ({ id: String(w.id), topic: w.topic!, status: w.status ?? null }));
  }

  private async save(c: ConnectionRow, state: RemoteWebhooksState) {
    await this.db.update(integrationConnections).set({ remoteWebhooks: state as unknown as Record<string, unknown> }).where(eq(integrationConnections.id, c.id));
    c.remoteWebhooks = state as unknown as Record<string, unknown>;
  }

  private present(c: ConnectionRow, state: RemoteWebhooksState, problem: string | null): WebhookStatus {
    const supported = capabilitiesOf(c.provider).autoWebhooks;
    const topics = (AUTO_WEBHOOK_TOPICS[c.provider] ?? []).map((topic) => {
      const item = state.items.find((i) => i.topic === topic);
      return { topic, registered: !!item, id: item?.id ?? null, status: item?.status ?? null };
    });
    const inactive = topics.find((t) => t.registered && t.status && t.status !== 'active');
    return {
      supported,
      registered: supported && topics.length > 0 && topics.every((t) => t.registered && (!t.status || t.status === 'active')),
      topics,
      registeredAt: state.registeredAt,
      checkedAt: state.checkedAt,
      blocker: supported ? this.blocker(c) : null,
      problem: problem ?? (inactive ? `The store switched the ${inactive.topic} webhook to "${inactive.status}". Register again to re-activate it.` : null),
    };
  }
}

/** Store API failures as a 4xx the portal shows as a normal error message. */
export function storeProblem(err: unknown): DomainError {
  if (err instanceof DomainError) return err;
  return new DomainError('STORE_API_ERROR', err instanceof Error ? err.message : String(err), HttpStatus.UNPROCESSABLE_ENTITY);
}
