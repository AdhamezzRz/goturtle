import { createHash } from 'node:crypto';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { and, count, desc, eq, inArray, like, lt, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { errorEvents, jobLocks } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import type { RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { likeEscape } from '../../db/helpers';
import { SettingsService } from '../settings/settings.service';
import { SecurityNotifier } from './security-notifier.service';
import type { ErrorEventsQueryDto } from './security.dto';

type ErrorRow = typeof errorEvents.$inferSelect;
export type ErrorStatus = ErrorRow['status'];

export interface CapturedError {
  kind: 'HTTP' | 'JOB';
  error: unknown;
  method?: string | null;
  /** Route pattern (`/api/v1/orders/:id`) — groups the same failure on different ids. */
  route?: string | null;
  /** The concrete URL that failed (query values of secret-looking keys are removed). */
  path?: string | null;
  statusCode?: number | null;
  jobName?: string | null;
  context?: Record<string, unknown> | null;
  at?: Date;
}

const SECRET_KEY = /pass(word|code)?|secret|token|api[-_]?key|authori[sz]ation|cookie|otp|^code$|pin|cvv|card|iban|signature|session/i;

/** Removes things that must never be stored: bearer tokens, API keys, JWTs, long numbers (phones, cards), e-mail addresses. */
export function scrubText(s: string): string {
  return s
    .replace(/Bearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bgt_(live|test)_[\w-]+/g, 'gt_$1_[redacted]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '[jwt]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/\+?\d[\d -]{9,}\d/g, '[number]')
    .replace(/\b[a-f0-9]{40,}\b/gi, '[hex]');
}

/** Deep copy with secret-looking keys replaced, strings scrubbed and size bounded. */
export function scrubValue(v: unknown, depth = 0): unknown {
  if (v == null || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return scrubText(v).slice(0, 300);
  if (depth > 3) return '[…]';
  if (Array.isArray(v)) return v.slice(0, 10).map((x) => scrubValue(x, depth + 1));
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 30)) out[k] = SECRET_KEY.test(k) ? '[redacted]' : scrubValue(val, depth + 1);
    return out;
  }
  return String(v).slice(0, 100);
}

/** `/x?token=abc&page=2` → `/x?token=[redacted]&page=2`. */
export function scrubPath(path: string): string {
  const [base, query] = path.split('?', 2);
  const cleanBase = scrubText(base);
  if (!query) return cleanBase.slice(0, 300);
  const parts = query.split('&').map((pair) => {
    const [k] = pair.split('=', 1);
    return SECRET_KEY.test(decodeURIComponent(k)) ? `${k}=[redacted]` : scrubText(pair);
  });
  return `${cleanBase}?${parts.join('&')}`.slice(0, 300);
}

/** Ids, numbers and quoted values vary between occurrences of the same bug — strip them before hashing. */
const normalise = (s: string) =>
  s
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '#')
    .replace(/'[^']*'|"[^"]*"/g, '?')
    .replace(/\d+/g, '#')
    .slice(0, 300);

/** Was this exception answered with a 5xx? Mirrors AllExceptionsFilter (constraint errors become 4xx there). */
export function isServerError(e: unknown): boolean {
  if (e instanceof DomainError) return e.status >= 500;
  if (e instanceof HttpException) return e.getStatus() >= 500;
  let cur = e as { code?: string; cause?: unknown } | undefined;
  for (let i = 0; i < 4 && cur; i++) {
    if (typeof cur.code === 'string' && /^ER_(DUP_ENTRY|NO_REFERENCED_ROW|ROW_IS_REFERENCED|LOCK_DEADLOCK|LOCK_WAIT_TIMEOUT)/.test(cur.code)) return false;
    cur = cur.cause as typeof cur;
  }
  return true;
}

function describe(e: unknown): { name: string; message: string; stack: string | null } {
  if (e instanceof Error) return { name: e.name || 'Error', message: e.message || '(no message)', stack: e.stack ?? null };
  return { name: typeof e, message: typeof e === 'string' ? e : JSON.stringify(e) ?? String(e), stack: null };
}

const ALERT_ROLES = ['SUPER_ADMIN'] as const;

/**
 * Error alerts: every unhandled 5xx (via ErrorCaptureInterceptor) and every
 * failed background job (read from job_locks by the `security.errors` job)
 * becomes one `error_events` row per fingerprint, counted, with first/last
 * seen. Admins are alerted on a new fingerprint, on a resolved error coming
 * back, and when one error repeats `errorAlertThreshold` times inside the
 * window. Recording never throws.
 */
@Injectable()
export class ErrorEventsService {
  private readonly log = new Logger(ErrorEventsService.name);

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly notifier: SecurityNotifier,
    private readonly audit: AuditService,
  ) {}

  fingerprintOf(c: Pick<CapturedError, 'kind' | 'method' | 'route' | 'path' | 'jobName'> & { name: string; message: string }): string {
    const where = c.kind === 'JOB' ? `job:${c.jobName}` : `${c.method ?? ''} ${c.route ?? (c.path ?? '').split('?')[0]}`;
    return createHash('sha256').update(`${c.kind}|${where}|${c.name}|${normalise(scrubText(c.message))}`).digest('hex');
  }

  /** Stores (or counts) one occurrence. Returns the row id, or null when storing failed. */
  async record(c: CapturedError): Promise<{ id: string; alerted: 'NEW' | 'REGRESSION' | 'RATE' | null } | null> {
    try {
      const d = describe(c.error);
      const message = scrubText(d.message).slice(0, 1000);
      const fingerprint = this.fingerprintOf({ ...c, name: d.name, message: d.message });
      const at = c.at ?? new Date();
      const fields = {
        name: d.name.slice(0, 120),
        message,
        stack: d.stack ? scrubText(d.stack).slice(0, 8000) : null,
        method: c.method ?? null,
        path: c.path ? scrubPath(c.path) : null,
        statusCode: c.statusCode ?? null,
        jobName: c.jobName?.slice(0, 60) ?? null,
        context: c.context ? (scrubValue(c.context) as Record<string, unknown>) : null,
      };
      const [existing] = await this.db.select().from(errorEvents).where(eq(errorEvents.fingerprint, fingerprint)).limit(1);
      if (!existing) {
        const created = await this.db
          .insert(errorEvents)
          .values({ fingerprint, kind: c.kind, ...fields, count: 1, windowStartedAt: at, windowCount: 1, firstSeenAt: at, lastSeenAt: at, lastAlertAt: at })
          .$returningId()
          .then((r) => r[0].id)
          .catch((err: { code?: string; cause?: { code?: string } }) => {
            if (err.code === 'ER_DUP_ENTRY' || err.cause?.code === 'ER_DUP_ENTRY') return null; // a parallel request won the insert
            throw err;
          });
        if (created) {
          await this.alert('NEW', { ...fields, id: created, count: 1, kind: c.kind });
          return { id: created, alerted: 'NEW' };
        }
        return this.record(c);
      }
      return await this.bump(existing, fields, at);
    } catch (err) {
      this.log.error(`could not store an error event: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }

  private async bump(row: ErrorRow, fields: Partial<ErrorRow>, at: Date) {
    const s = await this.settings.get('security');
    const windowMs = s.errorAlertWindowMinutes * 60_000;
    const freshWindow = at.getTime() - row.windowStartedAt.getTime() > windowMs;
    const windowStartedAt = freshWindow ? at : row.windowStartedAt;
    const windowCount = freshWindow ? 1 : row.windowCount + 1;
    let alerted: 'REGRESSION' | 'RATE' | null = null;
    if (row.status === 'RESOLVED') alerted = 'REGRESSION';
    else if (row.status === 'OPEN' && s.errorAlertThreshold > 0 && windowCount >= s.errorAlertThreshold && (!row.lastAlertAt || row.lastAlertAt <= windowStartedAt)) alerted = 'RATE'; // the NEW alert (same instant as the window start) does not count
    await this.db
      .update(errorEvents)
      .set({
        ...fields,
        count: sql`${errorEvents.count} + 1`,
        windowStartedAt,
        windowCount,
        lastSeenAt: at,
        ...(row.status === 'RESOLVED' ? { status: 'OPEN' as const, resolvedAt: null, resolvedById: null } : {}),
        ...(alerted ? { lastAlertAt: at } : {}),
      })
      .where(eq(errorEvents.id, row.id));
    if (alerted) await this.alert(alerted, { ...row, ...fields, count: row.count + 1, windowCount });
    return { id: row.id, alerted };
  }

  private async alert(why: 'NEW' | 'REGRESSION' | 'RATE', e: Partial<ErrorRow> & { id: string; kind: ErrorRow['kind']; count: number }) {
    const where = e.kind === 'JOB' ? `job ${e.jobName}` : `${e.method} ${e.path}`;
    const whereAr = e.kind === 'JOB' ? `المهمة ${e.jobName}` : `${e.method} ${e.path}`;
    const s = await this.settings.get('security');
    const text = {
      NEW: {
        en: { title: 'New server error', body: `${where}: ${e.message}. Open Settings → Security → Errors to review it.` },
        ar: { title: 'خطأ جديد في السيستم', body: `${whereAr}: ${e.message}. افتح الإعدادات ← الأمان ← الأخطاء عشان تراجعه.` },
      },
      REGRESSION: {
        en: { title: 'A resolved error is back', body: `${where}: ${e.message}. It was marked resolved and happened again.` },
        ar: { title: 'خطأ اتقفل ورجع تاني', body: `${whereAr}: ${e.message}. كان متعلّم إنه اتحل وحصل تاني.` },
      },
      RATE: {
        en: { title: 'Error repeating fast', body: `${where} failed ${e.windowCount ?? s.errorAlertThreshold} times in ${s.errorAlertWindowMinutes} minutes: ${e.message}` },
        ar: { title: 'خطأ بيتكرر بسرعة', body: `${whereAr} فشل ${e.windowCount ?? s.errorAlertThreshold} مرة في ${s.errorAlertWindowMinutes} دقيقة: ${e.message}` },
      },
    }[why];
    await this.notifier.toRoles([...ALERT_ROLES], { template: `security_error_${why.toLowerCase()}`, email: true, data: { errorEventId: e.id, why }, ...text });
  }

  // ------------------------------------------------------------------ failed jobs

  /**
   * JobsService stores `error: …` as the last result of a failed run. Each failure
   * not yet counted (run time newer than the event's last-seen) becomes an occurrence.
   */
  async scanFailedJobs(): Promise<number> {
    const failed = await this.db.select().from(jobLocks).where(like(jobLocks.lastResult, 'error:%'));
    let recorded = 0;
    for (const j of failed) {
      if (!j.lastRunAt) continue;
      const message = (j.lastResult ?? '').replace(/^error:\s*/, '');
      const err = Object.assign(new Error(message), { name: 'JobFailed' });
      const fp = this.fingerprintOf({ kind: 'JOB', jobName: j.name, name: err.name, message });
      const [seen] = await this.db.select({ lastSeenAt: errorEvents.lastSeenAt }).from(errorEvents).where(eq(errorEvents.fingerprint, fp)).limit(1);
      if (seen && seen.lastSeenAt.getTime() >= j.lastRunAt.getTime()) continue;
      err.stack = undefined;
      if (await this.record({ kind: 'JOB', error: err, jobName: j.name, at: j.lastRunAt })) recorded++;
    }
    return recorded;
  }

  /** Resolved / ignored events untouched for 90 days are removed. */
  async prune(): Promise<number> {
    const cutoff = new Date(Date.now() - 90 * 86_400_000);
    const [res] = (await this.db.delete(errorEvents).where(and(inArray(errorEvents.status, ['RESOLVED', 'IGNORED']), lt(errorEvents.lastSeenAt, cutoff)))) as unknown as [{ affectedRows: number }];
    return res.affectedRows;
  }

  // ------------------------------------------------------------------ review

  async list(q: ErrorEventsQueryDto) {
    const conds: SQL[] = [];
    if (q.status) conds.push(eq(errorEvents.status, q.status));
    if (q.kind) conds.push(eq(errorEvents.kind, q.kind));
    if (q.q) {
      const term = `%${likeEscape(q.q)}%`;
      conds.push(or(like(errorEvents.message, term), like(errorEvents.path, term), like(errorEvents.jobName, term), like(errorEvents.name, term))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }], byStatus] = await Promise.all([
      this.db
        .select({
          id: errorEvents.id, kind: errorEvents.kind, name: errorEvents.name, message: errorEvents.message, method: errorEvents.method, path: errorEvents.path,
          statusCode: errorEvents.statusCode, jobName: errorEvents.jobName, count: errorEvents.count, status: errorEvents.status,
          firstSeenAt: errorEvents.firstSeenAt, lastSeenAt: errorEvents.lastSeenAt, resolvedAt: errorEvents.resolvedAt,
        })
        .from(errorEvents)
        .where(where)
        .orderBy(desc(errorEvents.lastSeenAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(errorEvents).where(where),
      this.db.select({ status: errorEvents.status, n: count() }).from(errorEvents).groupBy(errorEvents.status),
    ]);
    const counts = { OPEN: 0, RESOLVED: 0, IGNORED: 0 } as Record<ErrorStatus, number>;
    for (const r of byStatus) counts[r.status] = Number(r.n);
    return { ...paginate(rows, Number(n), q), counts };
  }

  async get(id: string) {
    const [row] = await this.db.select().from(errorEvents).where(eq(errorEvents.id, id)).limit(1);
    if (!row) throw notFound('ErrorEvent', id);
    const { fingerprint: _fp, ...rest } = row;
    return rest;
  }

  async setStatus(id: string, status: ErrorStatus, note: string | undefined, p: Principal, meta: RequestMetaInfo) {
    const row = await this.get(id);
    const done = status !== 'OPEN';
    await this.db
      .update(errorEvents)
      .set({
        status,
        resolvedAt: done ? new Date() : null,
        resolvedById: done && p.kind === 'user' ? p.userId : null,
        resolutionNote: note?.trim() || (done ? row.resolutionNote : null),
        // Re-opened: count afresh so the rate alert can fire again.
        ...(status === 'OPEN' ? { windowStartedAt: new Date(), windowCount: 0 } : {}),
      })
      .where(eq(errorEvents.id, id));
    await this.audit.record(p, { action: `error_event.${status.toLowerCase()}`, entity: 'ErrorEvent', entityId: id, before: { status: row.status }, after: { status, note: note ?? null } }, meta);
    return this.get(id);
  }
}
