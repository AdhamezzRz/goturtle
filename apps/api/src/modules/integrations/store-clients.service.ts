import { Injectable, Logger } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { integrationConnections } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { decryptJson, encryptJson } from '../../common/crypto';
import { config } from '../../config';
import { fetchWithTimeout, snippet, type HttpResult } from '../notifications/providers/http';
import { validateWebhookUrl } from '../webhooks/url-guard';
import type { ConnectorCredentials } from './connectors';

export type ConnectionRow = typeof integrationConnections.$inferSelect;

/** Admin REST API version used for every Shopify call. */
export const SHOPIFY_API_VERSION = '2026-10';

/**
 * A store API call that did not work. `transient` failures (network, timeout,
 * 429, 5xx) are worth retrying; the rest need the merchant (bad token, missing
 * permission, order not found …).
 */
export class StoreApiError extends Error {
  constructor(
    message: string,
    public readonly transient: boolean,
    public readonly status: number | null = null,
    /** Seconds the store asked us to wait (Retry-After), when it said so. */
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(message);
  }
}

export interface StoreRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
  /** Statuses returned to the caller instead of being thrown (e.g. 404 / 422 the caller understands). */
  allow?: number[];
}

const LABELS: Record<string, string> = { SHOPIFY: 'Shopify', WOOCOMMERCE: 'WooCommerce', SALLA: 'Salla', ZID: 'Zid', YOUCAN: 'YouCan', EASYORDERS: 'EasyOrders', CUSTOM: 'Custom integration' };
export const storeLabel = (provider: string) => LABELS[provider] ?? provider;

/** Refresh the cached Shopify token this long before it expires. */
const TOKEN_SKEW_MS = 5 * 60_000;

/**
 * Authenticated calls to the store platforms' APIs with the connection's
 * (encrypted) credentials. One place for auth headers, the SSRF guard on
 * merchant-supplied hosts, and turning HTTP failures into StoreApiError.
 */
@Injectable()
export class StoreClientsService {
  private readonly log = new Logger('StoreClients');

  constructor(@InjectDb() private readonly db: Db) {}

  credentials(c: Pick<ConnectionRow, 'id' | 'credentials'>): ConnectorCredentials {
    if (!c.credentials) return {};
    try {
      return decryptJson<ConnectorCredentials>(c.credentials);
    } catch {
      this.log.error(`credentials of integration ${c.id} cannot be decrypted (ENCRYPTION_KEY changed?)`);
      return {};
    }
  }

  /** True when the connection has what the platform's API needs. */
  hasApiCredentials(c: ConnectionRow): boolean {
    const k = this.credentials(c);
    switch (c.provider) {
      case 'SHOPIFY': return !!k.accessToken || (!!k.clientId && !!k.clientSecret);
      case 'WOOCOMMERCE': return !!k.consumerKey && !!k.consumerSecret;
      case 'ZID': return !!k.accessToken && !!k.authorizationToken;
      default: return !!k.accessToken;
    }
  }

  /** What to tell the merchant when hasApiCredentials() is false. */
  missingCredentialsMessage(provider: string): string {
    switch (provider) {
      case 'SHOPIFY': return 'Add the Shopify app credentials first (Admin API access token, or client ID and client secret)';
      case 'WOOCOMMERCE': return 'Add the WooCommerce consumer key and secret first';
      case 'ZID': return 'Add the Zid manager token and authorization token first';
      case 'EASYORDERS': return 'Add the EasyOrders API key first';
      default: return `Add the ${storeLabel(provider)} access token first`;
    }
  }

  // ------------------------------------------------------------------ Shopify

  /**
   * Admin API token. Custom apps created in the Shopify admin have a
   * permanent token; apps created in the Dev Dashboard exchange client id +
   * secret for a 24 h token (client-credentials grant), cached encrypted.
   */
  async shopifyToken(c: ConnectionRow, forceRefresh = false): Promise<string> {
    const k = this.credentials(c);
    const canExchange = !!k.clientId && !!k.clientSecret;
    const expiresAt = k.accessTokenExpiresAt ? Date.parse(k.accessTokenExpiresAt) : null;
    const cachedOk = !!k.accessToken && (!expiresAt || expiresAt - TOKEN_SKEW_MS > Date.now());
    if (cachedOk && !(forceRefresh && canExchange)) return k.accessToken!;
    if (!canExchange) {
      if (k.accessToken) return k.accessToken;
      throw new StoreApiError(this.missingCredentialsMessage('SHOPIFY'), false);
    }
    let res: HttpResult;
    try {
      res = await fetchWithTimeout(`https://${c.shopDomain}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: k.clientId!, client_secret: k.clientSecret! }),
      });
    } catch (err) {
      throw new StoreApiError(`Shopify could not be reached: ${message(err)}`, true);
    }
    const json = (res.json ?? {}) as { access_token?: string; expires_in?: number };
    if (!res.ok || !json.access_token) {
      throw new StoreApiError(
        `Shopify refused the app credentials (${res.status}): ${snippet(res.text, 160) || 'no details'}. Check the client ID and secret, and that the app is installed on this store.`,
        res.status >= 500 || res.status === 429,
        res.status,
      );
    }
    const next: ConnectorCredentials = { ...k, accessToken: json.access_token, accessTokenExpiresAt: new Date(Date.now() + Math.max(60, Number(json.expires_in ?? 86_399)) * 1000).toISOString() };
    await this.db.update(integrationConnections).set({ credentials: encryptJson(next) }).where(eq(integrationConnections.id, c.id));
    c.credentials = encryptJson(next);
    return json.access_token;
  }

  /** `path` starts after /admin/api/{version}, e.g. `/orders.json?limit=50`; a full https URL (pagination link) is used as is. */
  async shopify(c: ConnectionRow, path: string, req: StoreRequest = {}): Promise<HttpResult> {
    const url = path.startsWith('https://') ? this.sameShopUrl(c, path) : `https://${c.shopDomain}/admin/api/${SHOPIFY_API_VERSION}${path}`;
    const call = async (token: string) =>
      this.send('Shopify', url, { 'X-Shopify-Access-Token': token, Accept: 'application/json', ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, { ...req, allow: [...(req.allow ?? []), 401] });
    let res = await call(await this.shopifyToken(c));
    if (res.status === 401) {
      const k = this.credentials(c);
      // An exchanged token can be revoked before its time: get a fresh one once.
      if (k.clientId && k.clientSecret) res = await call(await this.shopifyToken(c, true));
      if (res.status === 401 && !(req.allow ?? []).includes(401)) throw new StoreApiError('Shopify rejected the access token (401). Check the app credentials.', false, 401);
    }
    return res;
  }

  /** Pagination links must stay on the connection's own shop. */
  private sameShopUrl(c: ConnectionRow, url: string): string {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.host !== c.shopDomain) throw new StoreApiError('Shopify returned a pagination link for another host', false);
    return u.toString();
  }

  // ------------------------------------------------------------------ WooCommerce

  /** `path` starts after /wp-json/wc/v3, e.g. `/orders?per_page=50`. The store host is merchant-supplied, so it goes through the SSRF guard. */
  async woo(c: ConnectionRow, path: string, req: StoreRequest = {}): Promise<HttpResult> {
    const k = this.credentials(c);
    if (!k.consumerKey || !k.consumerSecret) throw new StoreApiError(this.missingCredentialsMessage('WOOCOMMERCE'), false);
    let base: string;
    try {
      base = await validateWebhookUrl(`https://${c.shopDomain}`, { production: config.isProd });
    } catch (err) {
      throw new StoreApiError(`The store address is not allowed: ${message(err)}`, false);
    }
    return this.send('WooCommerce', `${base.replace(/\/$/, '')}/wp-json/wc/v3${path}`, {
      Authorization: `Basic ${Buffer.from(`${k.consumerKey}:${k.consumerSecret}`).toString('base64')}`,
      Accept: 'application/json',
      ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    }, req);
  }

  // ------------------------------------------------------------------ Salla / Zid / YouCan / EasyOrders

  async salla(c: ConnectionRow, path: string, req: StoreRequest = {}): Promise<HttpResult> {
    const k = this.credentials(c);
    if (!k.accessToken) throw new StoreApiError(this.missingCredentialsMessage('SALLA'), false);
    return this.send('Salla', `https://api.salla.dev/admin/v2${path}`, this.bearer(k.accessToken, req), req);
  }

  async zid(c: ConnectionRow, path: string, req: StoreRequest = {}): Promise<HttpResult> {
    const k = this.credentials(c);
    if (!k.accessToken || !k.authorizationToken) throw new StoreApiError(this.missingCredentialsMessage('ZID'), false);
    return this.send('Zid', `https://api.zid.sa/v1${path}`, { ...this.bearer(k.authorizationToken, req), 'X-Manager-Token': k.accessToken, 'Accept-Language': 'en' }, req);
  }

  async youcan(c: ConnectionRow, path: string, req: StoreRequest = {}): Promise<HttpResult> {
    const k = this.credentials(c);
    if (!k.accessToken) throw new StoreApiError(this.missingCredentialsMessage('YOUCAN'), false);
    return this.send('YouCan', `https://api.youcan.shop${path}`, this.bearer(k.accessToken, req), req);
  }

  async easyOrders(c: ConnectionRow, path: string, req: StoreRequest = {}): Promise<HttpResult> {
    const k = this.credentials(c);
    if (!k.accessToken) throw new StoreApiError(this.missingCredentialsMessage('EASYORDERS'), false);
    return this.send('EasyOrders', `https://api.easy-orders.net/api/v1/external-apps${path}`, { 'Api-Key': k.accessToken, Accept: 'application/json', ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, req);
  }

  private bearer(token: string, req: StoreRequest): Record<string, string> {
    return { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}) };
  }

  // ------------------------------------------------------------------ shared

  private async send(label: string, url: string, headers: Record<string, string>, req: StoreRequest): Promise<HttpResult> {
    let res: HttpResult;
    try {
      res = await fetchWithTimeout(url, { method: req.method ?? 'GET', headers, body: req.body !== undefined ? JSON.stringify(req.body) : undefined, timeoutMs: req.timeoutMs ?? 10_000 });
    } catch (err) {
      throw new StoreApiError(`${label} could not be reached: ${message(err)}`, true);
    }
    if (res.ok || (req.allow ?? []).includes(res.status)) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    const transient = res.status === 429 || res.status >= 500 || res.status === 408;
    throw new StoreApiError(`${label} answered ${res.status}: ${explain(res)}`, transient, res.status, Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 3600) : null);
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The useful part of an error response (stores answer with HTML pages surprisingly often). */
function explain(res: HttpResult): string {
  if (res.status === 401) return 'the credentials were rejected';
  if (res.status === 403) return 'the credentials do not have permission for this';
  if (res.status === 404) return 'not found in the store';
  if (res.status === 429) return 'too many requests';
  const text = /^\s*</.test(res.text) ? '' : res.text;
  return snippet(text.replace(/\s+/g, ' ').trim(), 180) || 'no details';
}
