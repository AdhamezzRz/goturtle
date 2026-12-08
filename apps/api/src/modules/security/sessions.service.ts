import { Injectable, UnauthorizedException } from '@nestjs/common';
import { and, count, desc, eq, gt, isNull, like, lt, ne, or, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { authSessions, refreshTokens, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { config } from '../../config';
import { notFound } from '../../common/errors';
import { offsetOf, paginate, type PageQuery } from '../../common/pagination';
import type { RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { likeEscape } from '../../db/helpers';
import { SettingsService } from '../settings/settings.service';
import { parseDevice } from './device';
import { SecurityNotifier } from './security-notifier.service';

type SessionRow = typeof authSessions.$inferSelect;
const CACHE_TTL_MS = 15_000;

/**
 * "Where you're signed in". A session is one refresh-token family: it is
 * created at sign-in, touched on every token refresh and carried in the access
 * token as `sid`, so revoking it cuts the device off at once (AuthGuard checks
 * `isActive`) instead of when the 15-minute access token runs out.
 */
@Injectable()
export class SessionsService {
  private readonly cache = new Map<string, { at: number; active: boolean }>();

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly notifier: SecurityNotifier,
    private readonly audit: AuditService,
  ) {}

  /** Records a new sign-in and alerts the user when the device has not been seen on the account before. */
  async start(user: { id: string }, sessionId: string, meta: RequestMetaInfo, opts: { twoFactor?: boolean } = {}): Promise<{ newDevice: boolean }> {
    const d = parseDevice(meta.userAgent);
    const [known, [{ n }]] = await Promise.all([
      this.db.select({ id: authSessions.id }).from(authSessions).where(and(eq(authSessions.userId, user.id), eq(authSessions.deviceHash, d.hash))).limit(1),
      this.db.select({ n: count() }).from(authSessions).where(eq(authSessions.userId, user.id)),
    ]);
    const now = new Date();
    await this.db.insert(authSessions).values({
      id: sessionId, userId: user.id, deviceHash: d.hash, device: d.device, browser: d.browser, os: d.os, userAgent: meta.userAgent,
      ip: meta.ip, lastIp: meta.ip, twoFactor: !!opts.twoFactor, lastUsedAt: now, expiresAt: new Date(now.getTime() + config.jwt.refreshTtlDays * 86_400_000),
    });
    // The very first sign-in of an account is not "new" — there is nothing to compare it with.
    const newDevice = !known.length && Number(n) > 0;
    if (newDevice && (await this.settings.get('security')).newDeviceAlerts) {
      const where = `${d.browser} · ${d.os}`;
      const ip = meta.ip ?? '-';
      await this.notifier.toUsers([user.id], {
        template: 'security_new_device',
        email: true,
        data: { sessionId, device: d.device, browser: d.browser, os: d.os, ip: meta.ip },
        en: {
          title: 'New sign-in to your account',
          body: `Your GoTurtle account was just opened on ${where} (IP ${ip}). If this was not you, change your password and sign out the other devices from your profile → Security.`,
        },
        ar: {
          title: 'تسجيل دخول جديد لحسابك',
          body: `حسابك على جو تيرتل اتفتح دلوقتي من ${where} (IP ${ip}). لو مش انت، غيّر كلمة السر واخرج من باقي الأجهزة من الملف الشخصي ← الأمان.`,
        },
      });
    }
    return { newDevice };
  }

  /**
   * Token refresh: the session must still be open. Returns the row; sessions
   * that started before v1.2 (no row yet) are adopted on their first refresh.
   */
  async touch(sessionId: string, userId: string, meta: RequestMetaInfo): Promise<SessionRow> {
    const [row] = await this.db.select().from(authSessions).where(eq(authSessions.id, sessionId)).limit(1);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.jwt.refreshTtlDays * 86_400_000);
    if (!row) {
      const d = parseDevice(meta.userAgent);
      await this.db
        .insert(authSessions)
        .values({ id: sessionId, userId, deviceHash: d.hash, device: d.device, browser: d.browser, os: d.os, userAgent: meta.userAgent, ip: meta.ip, lastIp: meta.ip, lastUsedAt: now, expiresAt })
        .onDuplicateKeyUpdate({ set: { lastUsedAt: now } });
      const [created] = await this.db.select().from(authSessions).where(eq(authSessions.id, sessionId)).limit(1);
      return created;
    }
    if (row.revokedAt) throw new UnauthorizedException('This session was signed out — please sign in again');
    const d = parseDevice(meta.userAgent);
    await this.db
      .update(authSessions)
      .set({ lastUsedAt: now, lastIp: meta.ip ?? row.lastIp, expiresAt, browser: d.browser, os: d.os, userAgent: meta.userAgent ?? row.userAgent })
      .where(eq(authSessions.id, sessionId));
    return row;
  }

  /** Used by AuthGuard on every request (15 s cache; revocations in this process apply immediately). */
  async isActive(sessionId: string): Promise<boolean> {
    const hit = this.cache.get(sessionId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.active;
    const [row] = await this.db.select({ revokedAt: authSessions.revokedAt }).from(authSessions).where(eq(authSessions.id, sessionId)).limit(1);
    // No row = a session from before v1.2: valid until its refresh token says otherwise.
    const active = !row?.revokedAt;
    this.cache.set(sessionId, { at: Date.now(), active });
    if (this.cache.size > 5000) this.cache.clear();
    return active;
  }

  /** Drops the in-memory cache (after a database restore). */
  clearCache() {
    this.cache.clear();
  }

  async markTwoFactor(sessionId: string) {
    await this.db.update(authSessions).set({ twoFactor: true }).where(eq(authSessions.id, sessionId));
  }

  // ------------------------------------------------------------------ revoke

  private async revokeWhere(where: SQL | undefined, reason: string): Promise<number> {
    const rows = await this.db.select({ id: authSessions.id }).from(authSessions).where(and(where, isNull(authSessions.revokedAt)));
    const now = new Date();
    for (const r of rows) {
      await this.db.update(authSessions).set({ revokedAt: now, revokedReason: reason }).where(eq(authSessions.id, r.id));
      await this.db.update(refreshTokens).set({ revokedAt: now }).where(and(eq(refreshTokens.family, r.id), isNull(refreshTokens.revokedAt)));
      this.cache.set(r.id, { at: Date.now(), active: false });
    }
    return rows.length;
  }

  /** Sign-out of one device (called by AuthService.logout). */
  end(sessionId: string, reason = 'LOGOUT') {
    return this.revokeWhere(eq(authSessions.id, sessionId), reason);
  }

  /** Every session of a user, optionally keeping one (the caller's). Also revokes refresh tokens that never got a session row. */
  async endAllForUser(userId: string, reason: string, exceptSessionId?: string | null): Promise<number> {
    const n = await this.revokeWhere(and(eq(authSessions.userId, userId), exceptSessionId ? ne(authSessions.id, exceptSessionId) : undefined), reason);
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.userId, userId), isNull(refreshTokens.revokedAt), exceptSessionId ? ne(refreshTokens.family, exceptSessionId) : undefined));
    return n;
  }

  // ------------------------------------------------------------------ self service

  async listMine(userId: string, currentSessionId: string | null) {
    const rows = await this.db
      .select()
      .from(authSessions)
      .where(and(eq(authSessions.userId, userId), isNull(authSessions.revokedAt), gt(authSessions.expiresAt, new Date())))
      .orderBy(desc(authSessions.lastUsedAt))
      .limit(100);
    const out = rows.map((r) => ({ ...publicSession(r), current: r.id === currentSessionId }));
    return { sessions: out.sort((a, b) => Number(b.current) - Number(a.current)), currentSessionId };
  }

  async revokeMine(userId: string, sessionId: string, actor: Principal, meta: RequestMetaInfo) {
    const [row] = await this.db.select().from(authSessions).where(and(eq(authSessions.id, sessionId), eq(authSessions.userId, userId))).limit(1);
    if (!row) throw notFound('Session', sessionId);
    await this.end(sessionId, 'USER');
    await this.audit.record(actor, { action: 'session.revoke', entity: 'Session', entityId: sessionId, before: { device: row.device, browser: row.browser, os: row.os, ip: row.lastIp } }, meta);
    return { ok: true };
  }

  async revokeOthers(userId: string, currentSessionId: string | null, actor: Principal, meta: RequestMetaInfo) {
    const revoked = await this.endAllForUser(userId, 'USER', currentSessionId);
    await this.audit.record(actor, { action: 'session.revoke_others', entity: 'User', entityId: userId, after: { revoked } }, meta);
    return { ok: true, revoked };
  }

  // ------------------------------------------------------------------ admin

  async adminList(q: PageQuery & { userId?: string; includeEnded?: boolean }) {
    const conds: SQL[] = [];
    if (q.userId) conds.push(eq(authSessions.userId, q.userId));
    if (!q.includeEnded) conds.push(isNull(authSessions.revokedAt), gt(authSessions.expiresAt, new Date()));
    if (q.q) {
      const term = `%${likeEscape(q.q)}%`;
      conds.push(or(like(users.name, term), like(users.phone, term), like(authSessions.lastIp, term))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({ s: authSessions, userName: users.name, userRole: users.role, userPhone: users.phone })
        .from(authSessions)
        .innerJoin(users, eq(users.id, authSessions.userId))
        .where(where)
        .orderBy(desc(authSessions.lastUsedAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(authSessions).innerJoin(users, eq(users.id, authSessions.userId)).where(where),
    ]);
    return paginate(
      rows.map((r) => ({ ...publicSession(r.s), user: { id: r.s.userId, name: r.userName, role: r.userRole, phone: r.userPhone } })),
      Number(n),
      q,
    );
  }

  async adminRevoke(sessionId: string, actor: Principal, meta: RequestMetaInfo) {
    const [row] = await this.db.select().from(authSessions).where(eq(authSessions.id, sessionId)).limit(1);
    if (!row) throw notFound('Session', sessionId);
    await this.end(sessionId, 'ADMIN');
    await this.audit.record(actor, { action: 'session.admin_revoke', entity: 'Session', entityId: sessionId, before: { userId: row.userId, device: row.device, browser: row.browser, ip: row.lastIp } }, meta);
    return { ok: true };
  }

  async adminRevokeAll(userId: string, actor: Principal, meta: RequestMetaInfo) {
    const [u] = await this.db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw notFound('User', userId);
    const revoked = await this.endAllForUser(userId, 'ADMIN');
    await this.audit.record(actor, { action: 'session.admin_revoke_all', entity: 'User', entityId: userId, after: { revoked } }, meta);
    return { ok: true, revoked };
  }

  /** Housekeeping: sessions that ended or expired more than 60 days ago. */
  async prune(): Promise<number> {
    const cutoff = new Date(Date.now() - 60 * 86_400_000);
    const [res] = (await this.db.delete(authSessions).where(or(lt(authSessions.revokedAt, cutoff), lt(authSessions.expiresAt, cutoff)))) as unknown as [{ affectedRows: number }];
    return res.affectedRows;
  }
}

export function publicSession(r: SessionRow) {
  return {
    id: r.id, device: r.device, browser: r.browser, os: r.os, ip: r.ip, lastIp: r.lastIp, twoFactor: r.twoFactor,
    createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, expiresAt: r.expiresAt, revokedAt: r.revokedAt, revokedReason: r.revokedReason,
  };
}
