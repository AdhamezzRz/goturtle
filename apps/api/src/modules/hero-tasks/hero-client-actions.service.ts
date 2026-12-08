import { HttpStatus, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { checkOccurredAt, OFFLINE_ACTION_MAX_AGE_MS, OFFLINE_ACTION_MAX_FUTURE_MS } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { heroClientActions } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { DomainError } from '../../common/errors';
import { isDuplicateOn } from '../orders/ops-kit';

export type HeroClientAction = 'deliver' | 'fail' | 'returned' | 'return_out' | 'return_to_hub';

/** A PENDING claim older than this was left by a crashed request (requests time out at 120 s). */
const STALE_CLAIM_MS = 150_000;

export interface ClaimedAction {
  /** Row id of the claim, or null when the request carried no clientActionId. */
  id: string | null;
  /** Mark the claim applied inside the business transaction (same atomic unit as the action). */
  applied: (tx: DbOrTx, resultStatus: string, occurredAt?: Date) => Promise<void>;
  /** The action failed: release the key so a corrected resend (e.g. the right OTP) can use it. */
  release: () => Promise<void>;
}

/**
 * Idempotency for hero actions replayed by the offline outbox.
 *
 * `claim()` inserts the (courier, clientActionId) row as PENDING before any side
 * effect (OTP check, ledger, events). The unique key makes concurrent duplicates
 * collide: a second request sees APPLIED (→ replay the result) or PENDING
 * (→ 409 CLIENT_ACTION_IN_PROGRESS, retry later). The row turns APPLIED in the
 * same transaction as the order transition, so "applied" and "recorded" can
 * never disagree.
 */
@Injectable()
export class HeroClientActionsService {
  constructor(@InjectDb() private readonly db: Db) {}

  /** Validates `occurredAt` (last 24 h … 2 min ahead). Undefined → live action. */
  occurredAt(value: string | undefined, now = Date.now()): Date | undefined {
    if (value === undefined) return undefined;
    const r = checkOccurredAt(value, now);
    if (!r.ok) {
      throw new DomainError(
        'OCCURRED_AT_OUT_OF_RANGE',
        r.reason === 'IN_FUTURE' ? 'occurredAt is in the future — check the phone clock' : 'occurredAt must be within the last 24 hours',
        HttpStatus.UNPROCESSABLE_ENTITY,
        { occurredAt: value, receivedAt: new Date(now).toISOString(), maxAgeHours: OFFLINE_ACTION_MAX_AGE_MS / 3_600_000, maxFutureSeconds: OFFLINE_ACTION_MAX_FUTURE_MS / 1000, reason: r.reason },
      );
    }
    return r.at;
  }

  /**
   * Claims the key. Returns `'replay'` when this exact action was already applied
   * (the caller answers with the current state and does nothing else).
   */
  async claim(courierId: string, clientActionId: string | undefined, orderId: string, action: HeroClientAction): Promise<ClaimedAction | 'replay'> {
    if (!clientActionId) return { id: null, applied: async () => undefined, release: async () => undefined };
    for (let i = 0; i < 3; i++) {
      try {
        const [row] = await this.db.insert(heroClientActions).values({ courierId, clientActionId, orderId, action, state: 'PENDING' }).$returningId();
        return {
          id: row.id,
          applied: async (tx, resultStatus, occurredAt) => {
            await tx.update(heroClientActions).set({ state: 'APPLIED', resultStatus, occurredAt: occurredAt ?? null, appliedAt: new Date() }).where(eq(heroClientActions.id, row.id));
          },
          release: async () => {
            await this.db.delete(heroClientActions).where(and(eq(heroClientActions.id, row.id), eq(heroClientActions.state, 'PENDING')));
          },
        };
      } catch (err) {
        if (!isDuplicateOn(err, 'hero_client_actions_uq')) throw err;
      }
      const [existing] = await this.db
        .select()
        .from(heroClientActions)
        .where(and(eq(heroClientActions.courierId, courierId), eq(heroClientActions.clientActionId, clientActionId)))
        .limit(1);
      if (!existing) continue; // released in between: claim again
      if (existing.orderId !== orderId || existing.action !== action) {
        throw new DomainError('CLIENT_ACTION_CONFLICT', 'This clientActionId was already used for another action', HttpStatus.CONFLICT, {
          clientActionId, orderId: existing.orderId, action: existing.action,
        });
      }
      if (existing.state === 'APPLIED') return 'replay';
      if (Date.now() - existing.updatedAt.getTime() > STALE_CLAIM_MS) {
        await this.db.delete(heroClientActions).where(and(eq(heroClientActions.id, existing.id), eq(heroClientActions.state, 'PENDING')));
        continue;
      }
      break;
    }
    throw new DomainError('CLIENT_ACTION_IN_PROGRESS', 'This action is still being processed — try again in a few seconds', HttpStatus.CONFLICT, { clientActionId, retryAfterSeconds: 5 });
  }

  /** Runs `fn` under the claim: marks it applied inside `fn`'s transaction, releases it if `fn` throws. */
  async run<T>(claim: ClaimedAction, fn: (claim: ClaimedAction) => Promise<T>): Promise<T> {
    try {
      return await fn(claim);
    } catch (err) {
      await claim.release().catch(() => undefined);
      throw err;
    }
  }
}
