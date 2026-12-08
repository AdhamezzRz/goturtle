import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, gt, isNull, lt, or, type SQL } from 'drizzle-orm';
import { ROLE_PERMISSIONS } from '@goturtle/shared';
import type { Db } from '../../db/client';
import { apiKeys, brands, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { randomToken, sha256 } from '../../common/crypto';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { brandScope, principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import type { ApiKeysQueryDto, CreateApiKeyDto, RotateApiKeyDto } from './api-keys.dto';
import { SettingsService } from '../settings/settings.service'; // v1.2 security

export const MAX_ACTIVE_KEYS = 10;
export const KEY_PREFIX = 'gt_live_';
const PREFIX_LENGTH = 14;

/** Scopes an API key can carry: any brand-staff permission, or '*' for all of them. */
export const API_KEY_SCOPES = [...ROLE_PERMISSIONS.BRAND_STAFF];

/**
 * Brand API keys. The raw key (`gt_live_<43 chars>`) is shown once; only its
 * SHA-256 and a 14-char display prefix are stored. AuthGuard authenticates
 * `X-Api-Key` / `Authorization: Bearer gt_…` by hash lookup.
 */
@Injectable()
export class ApiKeysService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: SettingsService, // v1.2 security
  ) {}

  scopes() {
    return { scopes: API_KEY_SCOPES, wildcard: '*' };
  }

  async list(p: Principal, q: ApiKeysQueryDto) {
    const scope = brandScope(p);
    const conds: SQL[] = [];
    if (scope) conds.push(eq(apiKeys.brandId, scope));
    else if (q.brandId) conds.push(eq(apiKeys.brandId, q.brandId));
    if (!q.includeRevoked) conds.push(isNull(apiKeys.revokedAt));
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({
          id: apiKeys.id, brandId: apiKeys.brandId, brandName: brands.name, name: apiKeys.name, prefix: apiKeys.prefix, scopes: apiKeys.scopes,
          lastUsedAt: apiKeys.lastUsedAt, revokedAt: apiKeys.revokedAt, createdAt: apiKeys.createdAt, createdById: apiKeys.createdById, createdByName: users.name,
          expiresAt: apiKeys.expiresAt, rotatedFromId: apiKeys.rotatedFromId, // v1.2 security
        })
        .from(apiKeys)
        .innerJoin(brands, eq(brands.id, apiKeys.brandId))
        .leftJoin(users, eq(users.id, apiKeys.createdById))
        .where(where)
        .orderBy(desc(apiKeys.createdAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(apiKeys).where(where),
    ]);
    // v1.2 security: expiry + rotation age
    const now = Date.now();
    const { apiKeyRotationDays } = await this.settings.get('security');
    return paginate(
      rows.map((r) => {
        const expired = !!r.expiresAt && r.expiresAt.getTime() <= now;
        const active = !r.revokedAt && !expired;
        const ageDays = Math.floor((now - r.createdAt.getTime()) / 86_400_000);
        return { ...r, active, expired, ageDays, rotationDue: active && !r.expiresAt && ageDays >= apiKeyRotationDays };
      }),
      Number(n),
      q,
    );
  }

  /** v1.2 security: active keys older than the rotation policy, oldest first. */
  async rotationDue(p: Principal) {
    const scope = brandScope(p);
    const { apiKeyRotationDays } = await this.settings.get('security');
    const cutoff = new Date(Date.now() - apiKeyRotationDays * 86_400_000);
    const rows = await this.db
      .select({ id: apiKeys.id, brandId: apiKeys.brandId, brandName: brands.name, name: apiKeys.name, prefix: apiKeys.prefix, createdAt: apiKeys.createdAt, lastUsedAt: apiKeys.lastUsedAt })
      .from(apiKeys)
      .innerJoin(brands, eq(brands.id, apiKeys.brandId))
      .where(and(scope ? eq(apiKeys.brandId, scope) : undefined, isNull(apiKeys.revokedAt), isNull(apiKeys.expiresAt), lt(apiKeys.createdAt, cutoff)))
      .orderBy(asc(apiKeys.createdAt))
      .limit(200);
    const now = Date.now();
    return { rotationDays: apiKeyRotationDays, keys: rows.map((r) => ({ ...r, ageDays: Math.floor((now - r.createdAt.getTime()) / 86_400_000) })) };
  }

  /**
   * v1.2 security: issues a replacement key (same name and scopes). The old key
   * keeps working until the overlap window ends, so integrations can switch
   * without downtime; after that it is refused as expired.
   */
  async rotate(brandId: string, id: string, dto: RotateApiKeyDto, actor: Principal, meta: RequestMetaInfo) {
    const overlapHours = dto.overlapHours ?? (await this.settings.get('security')).apiKeyOverlapHours;
    const created = await this.db.transaction(async (tx) => {
      const [old] = await tx.select().from(apiKeys).where(and(eq(apiKeys.id, id), eq(apiKeys.brandId, brandId))).for('update');
      if (!old) throw notFound('API key', id);
      const now = new Date();
      if (old.revokedAt || (old.expiresAt && old.expiresAt <= now)) {
        throw new DomainError('API_KEY_INACTIVE', 'This key is revoked or expired — create a new key instead', HttpStatus.CONFLICT);
      }
      const [successor] = await tx.select({ id: apiKeys.id }).from(apiKeys).where(and(eq(apiKeys.rotatedFromId, id), isNull(apiKeys.revokedAt))).limit(1);
      if (successor) throw new DomainError('API_KEY_ALREADY_ROTATED', 'This key was already rotated — use its replacement', HttpStatus.CONFLICT);
      const overlapEnds = new Date(now.getTime() + overlapHours * 3_600_000);
      const oldExpiresAt = old.expiresAt && old.expiresAt < overlapEnds ? old.expiresAt : overlapEnds;
      const expiresAt = dto.expiresInDays ? new Date(now.getTime() + dto.expiresInDays * 86_400_000) : null;
      for (let attempt = 0; ; attempt++) {
        const raw = `${KEY_PREFIX}${randomToken(32)}`;
        const prefix = raw.slice(0, PREFIX_LENGTH);
        const [clash] = await tx.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.prefix, prefix)).limit(1);
        if (clash && attempt < 5) continue;
        const [row] = await tx
          .insert(apiKeys)
          .values({ brandId, name: old.name, prefix, keyHash: sha256(raw), scopes: old.scopes, createdById: principalUserId(actor), rotatedFromId: old.id, expiresAt })
          .$returningId();
        await tx.update(apiKeys).set({ expiresAt: oldExpiresAt }).where(eq(apiKeys.id, old.id));
        await this.audit.record(
          actor,
          { action: 'api_key.rotate', entity: 'ApiKey', entityId: row.id, before: { id: old.id, prefix: old.prefix }, after: { prefix, overlapHours, oldKeyExpiresAt: oldExpiresAt, expiresAt } },
          meta,
          tx,
        );
        return { id: row.id, raw, oldExpiresAt };
      }
    });
    const [row] = await this.db.select().from(apiKeys).where(eq(apiKeys.id, created.id)).limit(1);
    const { keyHash: _h, ...safe } = row;
    void _h;
    return {
      ...safe, active: true, key: created.raw,
      previous: { id, expiresAt: created.oldExpiresAt, overlapHours },
      warning: 'Copy this key now — it will not be shown again.',
    };
  }

  async create(brandId: string, dto: CreateApiKeyDto, actor: Principal, meta: RequestMetaInfo) {
    const scopes = normalizeScopes(dto.scopes);
    const created = await this.db.transaction(async (tx) => {
      // Lock the brand row so two concurrent creates cannot both pass the limit.
      await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, brandId)).for('update');
      // v1.2 security: expired keys do not count against the limit
      const [{ n }] = await tx
        .select({ n: count() })
        .from(apiKeys)
        .where(and(eq(apiKeys.brandId, brandId), isNull(apiKeys.revokedAt), or(isNull(apiKeys.expiresAt), gt(apiKeys.expiresAt, new Date()))));
      if (Number(n) >= MAX_ACTIVE_KEYS) {
        throw new DomainError('API_KEY_LIMIT', `A brand can have at most ${MAX_ACTIVE_KEYS} active API keys — revoke one first`, HttpStatus.CONFLICT);
      }
      for (let attempt = 0; ; attempt++) {
        const raw = `${KEY_PREFIX}${randomToken(32)}`;
        const prefix = raw.slice(0, PREFIX_LENGTH);
        const [clash] = await tx.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.prefix, prefix)).limit(1);
        if (clash && attempt < 5) continue;
        const [row] = await tx
          .insert(apiKeys)
          .values({
            brandId, name: dto.name.trim(), prefix, keyHash: sha256(raw), scopes, createdById: principalUserId(actor),
            expiresAt: dto.expiresInDays ? new Date(Date.now() + dto.expiresInDays * 86_400_000) : null, // v1.2 security
          })
          .$returningId();
        await this.audit.record(actor, { action: 'api_key.create', entity: 'ApiKey', entityId: row.id, after: { name: dto.name, prefix, scopes } }, meta, tx);
        return { id: row.id, raw, prefix };
      }
    });
    const [row] = await this.db.select().from(apiKeys).where(eq(apiKeys.id, created.id)).limit(1);
    const { keyHash: _h, ...safe } = row;
    void _h;
    return { ...safe, active: true, key: created.raw, warning: 'Copy this key now — it will not be shown again.' };
  }

  async revoke(id: string, actor: Principal, meta: RequestMetaInfo) {
    const scope = brandScope(actor);
    const [row] = await this.db
      .select()
      .from(apiKeys)
      .where(scope ? and(eq(apiKeys.id, id), eq(apiKeys.brandId, scope)) : eq(apiKeys.id, id))
      .limit(1);
    if (!row) throw notFound('API key', id);
    if (!row.revokedAt) {
      const revokedAt = new Date();
      await this.db.update(apiKeys).set({ revokedAt }).where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)));
      await this.audit.record(actor, { action: 'api_key.revoke', entity: 'ApiKey', entityId: id, before: { revokedAt: null }, after: { revokedAt } }, meta);
    }
    const [after] = await this.db.select().from(apiKeys).where(eq(apiKeys.id, id)).limit(1);
    const { keyHash: _h, ...safe } = after;
    void _h;
    return { ...safe, active: false };
  }
}

export function normalizeScopes(input: string[]): string[] {
  const unique = [...new Set(input.map((s) => s.trim()))];
  if (!unique.length) throw new DomainError('INVALID_SCOPES', 'Choose at least one scope', HttpStatus.BAD_REQUEST);
  if (unique.includes('*')) {
    if (unique.length > 1) throw new DomainError('INVALID_SCOPES', '"*" cannot be combined with other scopes', HttpStatus.BAD_REQUEST);
    return ['*'];
  }
  const invalid = unique.filter((s) => !(API_KEY_SCOPES as string[]).includes(s));
  if (invalid.length) {
    throw new DomainError('INVALID_SCOPES', `Unknown scopes: ${invalid.join(', ')}`, HttpStatus.BAD_REQUEST, { allowed: API_KEY_SCOPES });
  }
  return unique.sort();
}
