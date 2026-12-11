import { HttpStatus, Injectable } from '@nestjs/common';
import { and, count, desc, eq, isNull, type SQL } from 'drizzle-orm';
import type { Request } from 'express';
import type { Db } from '../../db/client';
import { brands, publishableKeys } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { randomToken } from '../../common/crypto';
import { DomainError, notFound } from '../../common/errors';
import { brandScope, principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import type { CreatePublishableKeyDto, PublishableKeysQueryDto, UpdatePublishableKeyDto } from './storefront.dto';
import { MinuteBudget, normalizeAllowedOrigin, originAllowed, ownOrigin, requestOrigin } from './widget-http';

export const PUBLISHABLE_PREFIX = 'gt_pk_';
export const MAX_ACTIVE_PUBLISHABLE_KEYS = 5;
const CACHE_TTL_MS = 30_000;

type KeyRow = typeof publishableKeys.$inferSelect;

/**
 * Publishable keys (`gt_pk_…`) for website widgets.
 *
 * Unlike an API key (`gt_live_…`) a publishable key is meant to sit in page
 * source, so it is deliberately weak: it only opens the widget quote endpoint,
 * only from the browser origins the brand listed, within a per-minute budget.
 * It never authenticates as an API key — the global AuthGuard rejects it — and
 * it cannot read or change orders.
 */
@Injectable()
export class PublishableKeysService {
  private readonly budget = new MinuteBudget();
  private readonly cache = new Map<string, { at: number; row: (KeyRow & { brandStatus: string }) | null }>();

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async list(p: Principal, q: PublishableKeysQueryDto) {
    const scope = brandScope(p);
    const conds: SQL[] = [];
    if (scope) conds.push(eq(publishableKeys.brandId, scope));
    else if (q.brandId) conds.push(eq(publishableKeys.brandId, q.brandId));
    if (!q.includeRevoked) conds.push(isNull(publishableKeys.revokedAt));
    const rows = await this.db
      .select({ key: publishableKeys, brandName: brands.name })
      .from(publishableKeys)
      .innerJoin(brands, eq(brands.id, publishableKeys.brandId))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(publishableKeys.createdAt))
      .limit(200);
    return { data: rows.map((r) => ({ ...present(r.key), brandName: r.brandName })), limits: { maxActiveKeys: MAX_ACTIVE_PUBLISHABLE_KEYS } };
  }

  async create(brandId: string, dto: CreatePublishableKeyDto, actor: Principal, meta: RequestMetaInfo) {
    const allowedOrigins = normalizeOrigins(dto.allowedOrigins);
    const id = await this.db.transaction(async (tx) => {
      // Lock the brand row so two concurrent creates cannot both pass the limit.
      await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).for('update');
      const [{ n }] = await tx.select({ n: count() }).from(publishableKeys).where(and(eq(publishableKeys.brandId, brandId), isNull(publishableKeys.revokedAt)));
      if (Number(n) >= MAX_ACTIVE_PUBLISHABLE_KEYS) {
        throw new DomainError('PUBLISHABLE_KEY_LIMIT', `A brand can have at most ${MAX_ACTIVE_PUBLISHABLE_KEYS} active publishable keys — revoke one first`, HttpStatus.CONFLICT);
      }
      const [row] = await tx
        .insert(publishableKeys)
        .values({
          brandId,
          name: dto.name.trim(),
          publicKey: `${PUBLISHABLE_PREFIX}${randomToken(24)}`,
          allowedOrigins,
          rateLimitPerMinute: dto.rateLimitPerMinute ?? 60,
          createdById: principalUserId(actor),
        })
        .$returningId();
      await this.audit.record(actor, { action: 'publishable_key.create', entity: 'PublishableKey', entityId: row.id, after: { name: dto.name, allowedOrigins } }, meta, tx);
      return row.id;
    });
    return present(await this.load(actor, id));
  }

  async update(p: Principal, id: string, dto: UpdatePublishableKeyDto, meta: RequestMetaInfo) {
    const before = await this.load(p, id);
    if (before.revokedAt) throw new DomainError('PUBLISHABLE_KEY_REVOKED', 'This key was revoked — create a new one', HttpStatus.CONFLICT);
    const patch: Partial<typeof publishableKeys.$inferInsert> = {};
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.allowedOrigins !== undefined) patch.allowedOrigins = normalizeOrigins(dto.allowedOrigins);
    if (dto.rateLimitPerMinute !== undefined) patch.rateLimitPerMinute = dto.rateLimitPerMinute;
    if (Object.keys(patch).length) {
      await this.db.update(publishableKeys).set(patch).where(eq(publishableKeys.id, id));
      this.cache.delete(before.publicKey);
      await this.audit.record(p, { action: 'publishable_key.update', entity: 'PublishableKey', entityId: id, before: present(before), after: patch }, meta);
    }
    return present(await this.load(p, id));
  }

  async revoke(p: Principal, id: string, meta: RequestMetaInfo) {
    const before = await this.load(p, id);
    if (!before.revokedAt) {
      await this.db.update(publishableKeys).set({ revokedAt: new Date() }).where(and(eq(publishableKeys.id, id), isNull(publishableKeys.revokedAt)));
      this.cache.delete(before.publicKey);
      await this.audit.record(p, { action: 'publishable_key.revoke', entity: 'PublishableKey', entityId: id, before: { revokedAt: null } }, meta);
    }
    return present(await this.load(p, id));
  }

  /**
   * Gate for widget endpoints: resolves the key from `?pk=` / `X-Publishable-Key`,
   * checks the browser origin against the key's list and spends one unit of its
   * per-minute budget. Throws the DomainError the widget shows to the developer.
   */
  async authorize(req: Request, rawKey: string | undefined): Promise<{ id: string; brandId: string; name: string }> {
    const key = (rawKey ?? req.get('x-publishable-key') ?? '').trim();
    if (!key) throw new DomainError('PUBLISHABLE_KEY_REQUIRED', 'Add your publishable key (gt_pk_…) — create one in the Brand portal → Website widgets', HttpStatus.UNAUTHORIZED);
    if (!key.startsWith(PUBLISHABLE_PREFIX)) {
      // Most likely someone pasted a secret API key into page source: say so clearly, and never accept it.
      throw new DomainError('PUBLISHABLE_KEY_INVALID', 'This is not a publishable key. Never put a secret API key (gt_live_…) in a web page.', HttpStatus.UNAUTHORIZED);
    }
    const row = await this.resolve(key);
    if (!row || row.revokedAt) throw new DomainError('PUBLISHABLE_KEY_INVALID', 'Unknown or revoked publishable key', HttpStatus.UNAUTHORIZED);
    if (row.brandStatus !== 'ACTIVE') throw new DomainError('BRAND_INACTIVE', 'This store is not active on GoTurtle', HttpStatus.FORBIDDEN);

    // Browsers leave out Origin on same-origin GETs (the portal's own preview): Sec-Fetch-Site says so instead.
    const origin = requestOrigin(req) ?? (req.get('sec-fetch-site') === 'same-origin' ? ownOrigin(req) : null);
    if (!origin) {
      throw new DomainError('ORIGIN_REQUIRED', 'Publishable keys only work from a web page (the request carried no Origin or Referer)', HttpStatus.FORBIDDEN);
    }
    if (origin !== ownOrigin(req) && !originAllowed(origin, row.allowedOrigins ?? [])) {
      throw new DomainError('ORIGIN_NOT_ALLOWED', `The website ${origin} is not in this key's allowed list — add it in the Brand portal → Website widgets`, HttpStatus.FORBIDDEN, { origin });
    }

    const wait = this.budget.take(row.id, row.rateLimitPerMinute);
    if (wait > 0) {
      throw new DomainError('RATE_LIMITED', 'Too many requests for this publishable key — try again shortly', HttpStatus.TOO_MANY_REQUESTS, { retryAfterSeconds: wait });
    }

    // Touch lastUsedAt / lastOrigin at most once a minute.
    if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000 || row.lastOrigin !== origin) {
      row.lastUsedAt = new Date();
      row.lastOrigin = origin.slice(0, 191);
      void this.db.update(publishableKeys).set({ lastUsedAt: row.lastUsedAt, lastOrigin: row.lastOrigin }).where(eq(publishableKeys.id, row.id)).catch(() => undefined);
    }
    return { id: row.id, brandId: row.brandId, name: row.name };
  }

  private async resolve(key: string) {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.row;
    const [found] = await this.db
      .select({ key: publishableKeys, brandStatus: brands.status })
      .from(publishableKeys)
      .innerJoin(brands, eq(brands.id, publishableKeys.brandId))
      .where(eq(publishableKeys.publicKey, key))
      .limit(1);
    const row = found ? { ...found.key, brandStatus: found.brandStatus as string } : null;
    this.cache.set(key, { at: Date.now(), row });
    if (this.cache.size > 5000) this.cache.clear();
    return row;
  }

  private async load(p: Principal, id: string): Promise<KeyRow> {
    const scope = brandScope(p);
    const [row] = await this.db
      .select()
      .from(publishableKeys)
      .where(scope ? and(eq(publishableKeys.id, id), eq(publishableKeys.brandId, scope)) : eq(publishableKeys.id, id))
      .limit(1);
    if (!row) throw notFound('Publishable key', id);
    return row;
  }
}

function present(k: KeyRow) {
  return { ...k, active: !k.revokedAt };
}

export function normalizeOrigins(input: string[]): string[] {
  const out: string[] = [];
  const invalid: string[] = [];
  for (const raw of input) {
    const o = normalizeAllowedOrigin(raw);
    if (!o) invalid.push(raw);
    else if (!out.includes(o)) out.push(o);
  }
  if (invalid.length) {
    throw new DomainError(
      'INVALID_ORIGIN',
      `Not a website origin: ${invalid.join(', ')}. Use the scheme and host only, e.g. https://shop.example.com or https://*.example.com`,
      HttpStatus.BAD_REQUEST,
      { invalid },
    );
  }
  if (!out.length) throw new DomainError('INVALID_ORIGIN', 'Add at least one website origin', HttpStatus.BAD_REQUEST);
  return out;
}
