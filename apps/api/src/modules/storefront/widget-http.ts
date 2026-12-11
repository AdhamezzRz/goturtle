import type { NextFunction, Request, Response } from 'express';

/**
 * Storefront widgets run on merchants' own websites, so the script and its
 * read-only API are deliberately cross-origin:
 *
 *   /widgets/…          the embeddable script (served from the web build)
 *   /api/v1/widgets/…   areas, fee quote (publishable key) and public tracking
 *
 * Both get `Access-Control-Allow-Origin: *` WITHOUT credentials — no cookie or
 * bearer token is ever read on these routes — and `Cross-Origin-Resource-Policy:
 * cross-origin` (helmet's default `same-origin` would block the <script> tag).
 * Origin restrictions of publishable keys are enforced on the server (403), not
 * through CORS, so a blocked site still gets a readable error.
 *
 * Must run after helmet and before the static handler / the portal CORS.
 */
export function storefrontCrossOrigin(req: Request, res: Response, next: NextFunction) {
  const path = req.path;
  const isApi = path.startsWith('/api/v1/widgets');
  const isAsset = path.startsWith('/widgets/');
  if (!isApi && !isAsset) return next();
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.removeHeader('Access-Control-Allow-Credentials');
  // The portal CORS (when CORS_ORIGINS is set) runs later and would add `Allow-Credentials: true`
  // or narrow the origin: on these routes the answer stays "anyone, without credentials".
  const set = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) => {
    const lower = name.toLowerCase();
    if (lower === 'access-control-allow-credentials') return res;
    if (lower === 'access-control-allow-origin') return set(name, '*');
    return set(name, value);
  }) as typeof res.setHeader;
  if (isApi) {
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Publishable-Key');
    res.setHeader('Access-Control-Max-Age', '600');
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
}

/** "https://Shop.Example.com/" → "https://shop.example.com"; null when it is not an http(s) origin. */
export function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.protocol}//${u.host.toLowerCase()}`;
  } catch {
    return null;
  }
}

/**
 * An allowed-origin entry is an exact origin or a one-level-deep wildcard:
 *   https://shop.example.com      exact
 *   https://*.example.com         any sub-domain of example.com (not example.com itself)
 * Returns the normalized entry, or null when it is not acceptable.
 */
export function normalizeAllowedOrigin(raw: string): string | null {
  const value = raw.trim().replace(/\/+$/, '');
  const m = /^(https?):\/\/\*\.([a-z0-9.-]+)(:\d{1,5})?$/i.exec(value);
  if (m) {
    const host = m[2].toLowerCase();
    // "*.com" would match the whole internet: require at least two labels after the star.
    if (host.split('.').filter(Boolean).length < 2) return null;
    return `${m[1].toLowerCase()}://*.${host}${m[3] ?? ''}`;
  }
  if (value.includes('*')) return null;
  const origin = normalizeOrigin(value);
  if (!origin) return null;
  // Reject entries that carried a path, query or credentials — they would never match an Origin header.
  try {
    const u = new URL(value);
    if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) return null;
  } catch {
    return null;
  }
  return origin;
}

export function originAllowed(origin: string, allowed: readonly string[]): boolean {
  for (const entry of allowed) {
    if (entry === origin) return true;
    const star = entry.indexOf('://*.');
    if (star > 0) {
      const scheme = entry.slice(0, star);
      const suffix = entry.slice(star + 4); // ".example.com[:port]"
      if (origin.startsWith(`${scheme}://`) && origin.endsWith(suffix) && origin.length > scheme.length + 3 + suffix.length) return true;
    }
  }
  return false;
}

/** The browser origin of a request: `Origin`, else the origin of `Referer` (same-origin GETs carry no Origin). */
export function requestOrigin(req: Request): string | null {
  return normalizeOrigin(req.get('origin')) ?? normalizeOrigin(req.get('referer'));
}

/** Where this API itself is reachable (the brand portal previews widgets from here). */
export function ownOrigin(req: Request): string | null {
  const host = req.get('host');
  return host ? normalizeOrigin(`${req.protocol}://${host}`) : null;
}

/**
 * Fixed-window counter per key. GoTurtle runs as one Node process (see
 * docs/DEPLOY_HOSTINGER.md), so memory is the right place; a restart only
 * resets the current minute.
 */
export class MinuteBudget {
  private readonly windows = new Map<string, { start: number; count: number }>();

  /** Counts one request; returns seconds to wait when the budget is used up, otherwise 0. */
  take(key: string, limit: number, now = Date.now()): number {
    const w = this.windows.get(key);
    if (!w || now - w.start >= 60_000) {
      this.windows.set(key, { start: now, count: 1 });
      if (this.windows.size > 20_000) this.sweep(now);
      return 0;
    }
    if (w.count >= limit) return Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000));
    w.count++;
    return 0;
  }

  private sweep(now: number) {
    for (const [k, w] of this.windows) if (now - w.start >= 60_000) this.windows.delete(k);
  }
}
