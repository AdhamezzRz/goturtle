import { HttpStatus, Injectable } from '@nestjs/common';
import { and, eq, lt } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { idempotencyKeys } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { sha256 } from '../../common/crypto';
import { DomainError } from '../../common/errors';
import { isDuplicateOn } from './ops-kit';

export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const IDEMPOTENCY_REPLAYED_HEADER = 'Idempotent-Replayed';
/** Keys are remembered for 30 days. */
export const IDEMPOTENCY_RETENTION_MS = 30 * 86_400_000;
/** A first request that has not finished after this long is treated as crashed and may be retried. */
const IN_PROGRESS_TIMEOUT_MS = 60_000;
const KEY_FORMAT = /^[\x21-\x7e]{1,120}$/;

/**
 * `Idempotency-Key` for POST /orders.
 *
 * An integration that times out cannot know whether its order was created, so
 * it retries — with the same key. The first request creates the order; every
 * later request with that key (and the same body) gets the same order back
 * with `Idempotent-Replayed: true` instead of a second shipment.
 *
 *  - same key, different body  → 422 IDEMPOTENCY_KEY_REUSED
 *  - same key, first still running → 409 IDEMPOTENCY_IN_PROGRESS (retry shortly)
 *  - the first request failed (validation, zone not found …) → the key is released,
 *    so the corrected request can use it again.
 * Keys are scoped to the brand and kept for 30 days.
 */
@Injectable()
export class IdempotencyService {
  constructor(@InjectDb() private readonly db: Db) {}

  async run<T extends { id: string }>(
    brandId: string,
    rawKey: string,
    body: unknown,
    create: () => Promise<T>,
    load: (orderId: string) => Promise<T>,
  ): Promise<{ result: T; replayed: boolean }> {
    const key = rawKey.trim();
    if (!KEY_FORMAT.test(key)) {
      throw new DomainError('IDEMPOTENCY_KEY_INVALID', `${IDEMPOTENCY_HEADER} must be 1–120 printable ASCII characters without spaces`, HttpStatus.BAD_REQUEST);
    }
    const requestHash = sha256(canonicalJson(body));
    const scope = and(eq(idempotencyKeys.brandId, brandId), eq(idempotencyKeys.idemKey, key));

    let claimed = false;
    try {
      await this.db.insert(idempotencyKeys).values({ brandId, idemKey: key, requestHash });
      claimed = true;
    } catch (err) {
      if (!isDuplicateOn(err, 'idem_brand_key_uq')) throw err;
    }

    if (!claimed) {
      const [row] = await this.db.select().from(idempotencyKeys).where(scope).limit(1);
      if (!row) {
        // Released between our insert and select (the first request just failed): start over once.
        return this.run(brandId, key, body, create, load);
      }
      if (row.requestHash !== requestHash) {
        throw new DomainError('IDEMPOTENCY_KEY_REUSED', `This ${IDEMPOTENCY_HEADER} was already used with a different request body`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (row.orderId) return { result: await load(row.orderId), replayed: true };
      if (Date.now() - row.createdAt.getTime() < IN_PROGRESS_TIMEOUT_MS) {
        throw new DomainError('IDEMPOTENCY_IN_PROGRESS', 'The first request with this key is still being processed — retry in a few seconds', HttpStatus.CONFLICT, { retryAfterSeconds: 5 });
      }
      // The first request died without finishing: take the key over (only one taker wins the delete).
      await this.db.delete(idempotencyKeys).where(and(scope, eq(idempotencyKeys.id, row.id)));
      return this.run(brandId, key, body, create, load);
    }

    let result: T;
    try {
      result = await create();
    } catch (err) {
      await this.db.delete(idempotencyKeys).where(scope).catch(() => undefined);
      throw err;
    }
    await this.db.update(idempotencyKeys).set({ orderId: result.id }).where(scope);
    if (Math.random() < 0.02) void this.prune().catch(() => undefined);
    return { result, replayed: false };
  }

  /** Forgets keys older than the retention window. */
  async prune(now = Date.now()): Promise<void> {
    await this.db.delete(idempotencyKeys).where(lt(idempotencyKeys.createdAt, new Date(now - IDEMPOTENCY_RETENTION_MS)));
  }
}

/** JSON with object keys sorted, so `{a:1,b:2}` and `{b:2,a:1}` hash the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(',')}}`;
}
