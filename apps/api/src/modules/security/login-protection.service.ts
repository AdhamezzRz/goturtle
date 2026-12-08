import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gt, isNull, lt, or } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { loginAttempts, loginLocks, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import type { RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { loadByIds } from '../../db/helpers';
import { SettingsService } from '../settings/settings.service';

export interface LoginAccount {
  /** users.id when the identifier matched an account, else the normalised identifier. */
  subject: string;
  userId: string | null;
  /** What the person typed (normalised) — shown on the admin screen. */
  label: string;
}

export type FailureReason = 'BAD_PASSWORD' | 'UNKNOWN_ACCOUNT' | 'BAD_CODE';

const MAX_LOCK_MINUTES = 24 * 60;
const LEVEL_RESET_MS = 24 * 3_600_000;

/**
 * Sign-in lockout. Failures are counted per account and per IP address inside
 * a sliding window; reaching the threshold locks the subject, and every
 * repeated lock doubles the previous one (15 min → 30 → 60 … capped at 24 h).
 * A successful sign-in, a password reset or an admin unlock clears the account.
 * Unknown identifiers are tracked the same way, so the response never reveals
 * whether an account exists.
 */
@Injectable()
export class LoginProtectionService {
  private readonly log = new Logger(LoginProtectionService.name);

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  account(user: { id: string } | null | undefined, identifier: string): LoginAccount {
    const label = identifier.trim().toLowerCase().slice(0, 191);
    return user ? { subject: user.id, userId: user.id, label } : { subject: `?${label}`.slice(0, 191), userId: null, label };
  }

  /** Throws ACCOUNT_LOCKED (429) while the account or the caller's IP is locked. */
  async assertAllowed(account: LoginAccount, meta: RequestMetaInfo): Promise<void> {
    const now = new Date();
    const rows = await this.db
      .select({ scope: loginLocks.scope, lockedUntil: loginLocks.lockedUntil })
      .from(loginLocks)
      .where(
        and(
          gt(loginLocks.lockedUntil, now),
          or(
            and(eq(loginLocks.scope, 'ACCOUNT'), eq(loginLocks.subject, account.subject)),
            meta.ip ? and(eq(loginLocks.scope, 'IP'), eq(loginLocks.subject, meta.ip)) : undefined,
          ),
        ),
      );
    const active = rows.filter((r) => r.lockedUntil).sort((a, b) => b.lockedUntil!.getTime() - a.lockedUntil!.getTime())[0];
    if (!active) return;
    await this.logAttempt(account, meta, false, 'LOCKED');
    throw lockedError(active.scope, active.lockedUntil!);
  }

  /**
   * Counts a failed attempt. Throws ACCOUNT_LOCKED when this failure reaches
   * the threshold; otherwise returns how many attempts are left (null = lockout off).
   */
  async recordFailure(account: LoginAccount, meta: RequestMetaInfo, reason: FailureReason): Promise<{ attemptsLeft: number | null }> {
    const s = await this.settings.get('security');
    await this.logAttempt(account, meta, false, reason);
    const accountResult = await this.bump('ACCOUNT', account.subject, account.label, account.userId, s.lockoutThreshold, s);
    const ipResult = meta.ip ? await this.bump('IP', meta.ip, meta.ip, null, s.ipLockoutThreshold, s) : null;
    const locked = accountResult.lockedUntil ? { scope: 'ACCOUNT' as const, until: accountResult.lockedUntil, r: accountResult } : ipResult?.lockedUntil ? { scope: 'IP' as const, until: ipResult.lockedUntil, r: ipResult } : null;
    if (locked) {
      await this.audit.record(
        null,
        {
          action: 'auth.lockout',
          entity: 'LoginLock',
          entityId: locked.r.id,
          after: { scope: locked.scope, subject: locked.scope === 'IP' ? meta.ip : account.label, userId: account.userId, lockedUntil: locked.until, level: locked.r.level, reason },
        },
        meta,
      );
      throw lockedError(locked.scope, locked.until);
    }
    return { attemptsLeft: s.lockoutThreshold > 0 ? Math.max(0, s.lockoutThreshold - accountResult.failures) : null };
  }

  /** A completed sign-in clears the account's counter and lock history. */
  async recordSuccess(account: LoginAccount, meta: RequestMetaInfo): Promise<void> {
    await this.logAttempt(account, meta, true, null);
    await this.db.delete(loginLocks).where(and(eq(loginLocks.scope, 'ACCOUNT'), eq(loginLocks.subject, account.subject)));
  }

  /** Password reset proves ownership of the phone: lift any lock on the account. */
  async clearAccount(userId: string): Promise<void> {
    await this.db.delete(loginLocks).where(and(eq(loginLocks.scope, 'ACCOUNT'), eq(loginLocks.subject, userId)));
  }

  private async bump(scope: 'ACCOUNT' | 'IP', subject: string, label: string, userId: string | null, threshold: number, s: { lockoutWindowMinutes: number; lockoutMinutes: number }) {
    const now = new Date();
    if (threshold <= 0) return { id: null, failures: 0, level: 0, lockedUntil: null as Date | null };
    await this.db
      .insert(loginLocks)
      .values({ scope, subject, label, userId, failures: 0, windowStartedAt: now })
      .onDuplicateKeyUpdate({ set: { subject } });
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(loginLocks).where(and(eq(loginLocks.scope, scope), eq(loginLocks.subject, subject))).for('update');
      const windowExpired = now.getTime() - row.windowStartedAt.getTime() > s.lockoutWindowMinutes * 60_000;
      let failures = (windowExpired ? 0 : row.failures) + 1;
      let level = row.lastFailureAt && now.getTime() - row.lastFailureAt.getTime() > LEVEL_RESET_MS ? 0 : row.level;
      let lockedUntil: Date | null = null;
      if (failures >= threshold) {
        const minutes = Math.min(MAX_LOCK_MINUTES, s.lockoutMinutes * 2 ** level);
        lockedUntil = new Date(now.getTime() + minutes * 60_000);
        level += 1;
        failures = 0;
      }
      await tx
        .update(loginLocks)
        .set({
          failures, level, label, userId: userId ?? row.userId, lastFailureAt: now,
          windowStartedAt: windowExpired || lockedUntil ? now : row.windowStartedAt,
          ...(lockedUntil ? { lockedUntil } : {}),
        })
        .where(eq(loginLocks.id, row.id));
      return { id: row.id, failures, level, lockedUntil };
    });
  }

  private async logAttempt(account: LoginAccount, meta: RequestMetaInfo, success: boolean, reason: string | null) {
    try {
      await this.db.insert(loginAttempts).values({ identifier: account.label || '-', userId: account.userId, ip: meta.ip, userAgent: meta.userAgent, success, reason });
    } catch (err) {
      this.log.warn(`login attempt log failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  // ------------------------------------------------------------------ admin

  /** Active locks, accounts close to a lock, and the latest failed sign-ins. */
  async overview() {
    const now = new Date();
    const [locks, recent] = await Promise.all([
      this.db
        .select()
        .from(loginLocks)
        .where(or(gt(loginLocks.lockedUntil, now), gt(loginLocks.failures, 0)))
        .orderBy(desc(loginLocks.updatedAt))
        .limit(100),
      this.db.select().from(loginAttempts).where(eq(loginAttempts.success, false)).orderBy(desc(loginAttempts.createdAt)).limit(50),
    ]);
    const people = await loadByIds(this.db, users, users.id, [...locks.map((l) => l.userId), ...recent.map((r) => r.userId)]);
    const person = (id: string | null) => {
      const u = id ? people.get(id) : undefined;
      return u ? { id: u.id, name: u.name, role: u.role, phone: u.phone } : null;
    };
    return {
      locks: locks.map((l) => ({
        id: l.id, scope: l.scope, label: l.label ?? l.subject, user: person(l.userId), failures: l.failures, level: l.level,
        locked: !!l.lockedUntil && l.lockedUntil > now, lockedUntil: l.lockedUntil && l.lockedUntil > now ? l.lockedUntil : null, lastFailureAt: l.lastFailureAt,
      })),
      recentFailures: recent.map((r) => ({ id: r.id, identifier: r.identifier, user: person(r.userId), ip: r.ip, reason: r.reason, createdAt: r.createdAt })),
    };
  }

  async lockFor(userId: string) {
    const [l] = await this.db.select().from(loginLocks).where(and(eq(loginLocks.scope, 'ACCOUNT'), eq(loginLocks.subject, userId))).limit(1);
    const now = new Date();
    return l ? { id: l.id, failures: l.failures, locked: !!l.lockedUntil && l.lockedUntil > now, lockedUntil: l.lockedUntil && l.lockedUntil > now ? l.lockedUntil : null } : null;
  }

  async unlock(id: string, actor: Principal, meta: RequestMetaInfo) {
    const [row] = await this.db.select().from(loginLocks).where(eq(loginLocks.id, id)).limit(1);
    if (!row) throw notFound('Lock', id);
    await this.db.delete(loginLocks).where(eq(loginLocks.id, id));
    await this.audit.record(actor, { action: 'auth.unlock', entity: 'LoginLock', entityId: id, before: { scope: row.scope, subject: row.label ?? row.subject, userId: row.userId, lockedUntil: row.lockedUntil, level: row.level } }, meta);
    return { ok: true };
  }

  /** Housekeeping: old history and idle counters. */
  async prune(): Promise<number> {
    const cutoff = new Date(Date.now() - 30 * 86_400_000);
    const [a] = (await this.db.delete(loginAttempts).where(lt(loginAttempts.createdAt, cutoff))) as unknown as [{ affectedRows: number }];
    const idle = new Date(Date.now() - 2 * LEVEL_RESET_MS);
    await this.db.delete(loginLocks).where(and(lt(loginLocks.updatedAt, idle), or(isNull(loginLocks.lockedUntil), lt(loginLocks.lockedUntil, new Date()))));
    return a.affectedRows;
  }
}

function lockedError(scope: 'ACCOUNT' | 'IP', until: Date): DomainError {
  const seconds = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  const wait = minutes >= 120 ? `${Math.ceil(minutes / 60)} hours` : minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return new DomainError(
    'ACCOUNT_LOCKED',
    scope === 'IP'
      ? `Too many failed sign-ins from this network. Try again in ${wait}.`
      : `Too many failed sign-ins. This account is locked for ${wait} — or reset your password to unlock it now.`,
    HttpStatus.TOO_MANY_REQUESTS,
    { scope, lockedUntil: until.toISOString(), retryAfterSeconds: seconds },
  );
}
