import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { jobLocks, notifications, statusDaily, statusIncidents, type StatusIncidentUpdate } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import { config } from '../../config';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import type { RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { cairoOffsetMinutes, cairoToday } from '../../db/helpers';
import { SettingsService } from '../settings/settings.service';
import { STATUS_COMPONENTS, type CreateIncidentDto, type IncidentsQueryDto, type IncidentUpdateDto, type StatusComponent } from './status.dto';

export type ComponentState = 'ok' | 'degraded' | 'down';
type IncidentRow = typeof statusIncidents.$inferSelect;

/** One sample every 5 minutes → 288 per Cairo day. */
export const SAMPLE_SECONDS = 300;
const SAMPLES_PER_DAY = 86_400 / SAMPLE_SECONDS;
const HISTORY_DAYS = 90;
const CACHE_MS = 20_000;

const RANK: Record<ComponentState, number> = { ok: 0, degraded: 1, down: 2 };
const worst = (a: ComponentState, b: ComponentState): ComponentState => (RANK[a] >= RANK[b] ? a : b);
const IMPACT_STATE: Record<IncidentRow['impact'], ComponentState> = { MINOR: 'degraded', MAJOR: 'degraded', CRITICAL: 'down', MAINTENANCE: 'degraded' };

export interface LiveCheck {
  component: StatusComponent;
  state: ComponentState;
  /** Public, non-sensitive facts (latency, last job run age). */
  detail: Record<string, number | string | null>;
  /** Ops-only facts (provider names, failing job names). */
  internal?: Record<string, unknown>;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
function daysBack(today: string, n: number): string[] {
  const base = new Date(`${today}T12:00:00Z`).getTime();
  return Array.from({ length: n }, (_, i) => isoDay(new Date(base - (n - 1 - i) * 86_400_000)));
}

/**
 * Public status page: live checks of the API, database, background jobs and
 * notification providers; a `status.sample` job that rolls a sample every
 * 5 minutes into `status_daily` for the 90-day uptime bars; and incidents
 * that ops post and resolve. The public payload is cached for 20 s and
 * never includes provider names, hosts or error text.
 */
@Injectable()
export class StatusService implements OnModuleInit {
  private cache: { at: number; body: unknown } | null = null;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'status.sample', everySeconds: SAMPLE_SECONDS - 10, run: () => this.sample() });
  }

  // ------------------------------------------------------------------ live checks

  async checks(): Promise<LiveCheck[]> {
    const [database, jobs, notif] = await Promise.all([this.checkDatabase(), this.checkJobs(), this.checkNotifications()]);
    return [{ component: 'api', state: 'ok', detail: { uptimeSeconds: Math.round(process.uptime()) } }, database, jobs, notif];
  }

  private async checkDatabase(): Promise<LiveCheck> {
    const started = Date.now();
    try {
      await this.db.execute(sql`select 1`);
      const ms = Date.now() - started;
      return { component: 'database', state: ms > 1500 ? 'degraded' : 'ok', detail: { latencyMs: ms } };
    } catch (err) {
      return { component: 'database', state: 'down', detail: { latencyMs: null }, internal: { error: err instanceof Error ? err.message : String(err) } };
    }
  }

  private async checkJobs(): Promise<LiveCheck> {
    try {
      const rows = await this.db.select().from(jobLocks);
      const registered = new Map(this.jobs.list().map((j) => [j.name, j.everySeconds]));
      const now = Date.now();
      let latest = 0;
      const overdue: string[] = [];
      const failing: string[] = [];
      for (const r of rows) {
        const every = registered.get(r.name);
        if (every === undefined || !r.lastRunAt) continue;
        const ran = r.lastRunAt.getTime();
        latest = Math.max(latest, ran);
        if (now - ran > (every * 2 + 600) * 1000) overdue.push(r.name);
        if (r.lastResult?.startsWith('error') && now - ran < 3_600_000) failing.push(r.name);
      }
      const age = latest ? Math.round((now - latest) / 1000) : null;
      const state: ComponentState = age === null || age > 900 ? 'down' : age > 300 || overdue.length || failing.length ? 'degraded' : 'ok';
      return { component: 'jobs', state, detail: { lastRunSecondsAgo: age, failing: failing.length, overdue: overdue.length }, internal: { failing, overdue } };
    } catch {
      return { component: 'jobs', state: 'down', detail: { lastRunSecondsAgo: null, failing: 0, overdue: 0 } };
    }
  }

  /** Per channel: delivery results of the last hour. Mostly-failing sends (≥ 5) mean degraded. */
  private async checkNotifications(): Promise<LiveCheck> {
    const since = new Date(Date.now() - 3_600_000);
    const providers = { SMS: config.notifications.sms, WHATSAPP: config.notifications.whatsapp, EMAIL: config.notifications.email };
    try {
      const rows = await this.db
        .select({ channel: notifications.channel, status: notifications.status, n: count() })
        .from(notifications)
        .where(and(gte(notifications.createdAt, since), or(eq(notifications.status, 'SENT'), eq(notifications.status, 'FAILED')), sql`${notifications.channel} in ('SMS', 'WHATSAPP', 'EMAIL')`))
        .groupBy(notifications.channel, notifications.status);
      let state: ComponentState = 'ok';
      const channels: Record<string, { provider: string; sandbox: boolean; sent: number; failed: number; state: ComponentState }> = {};
      for (const [ch, provider] of Object.entries(providers)) {
        const sent = rows.filter((r) => r.channel === ch && r.status !== 'FAILED').reduce((a, r) => a + Number(r.n), 0);
        const failed = rows.filter((r) => r.channel === ch && r.status === 'FAILED').reduce((a, r) => a + Number(r.n), 0);
        const chState: ComponentState = failed >= 5 && failed > sent ? (sent === 0 ? 'down' : 'degraded') : 'ok';
        // One channel failing is a partial outage of notifications, not a full one.
        state = worst(state, chState === 'down' ? 'degraded' : chState);
        channels[ch] = { provider: provider || 'console', sandbox: (provider || 'console') === 'console', sent, failed, state: chState };
      }
      const detail: Record<string, string> = {};
      for (const [ch, c] of Object.entries(channels)) detail[ch.toLowerCase()] = c.state;
      return { component: 'notifications', state, detail, internal: { channels } };
    } catch {
      return { component: 'notifications', state: 'degraded', detail: {} };
    }
  }

  // ------------------------------------------------------------------ sampling

  /** Adds one sample per component to today's row (the `status.sample` job). */
  async sample(at: Date = new Date()): Promise<string> {
    const checks = await this.checks();
    const day = cairoToday(at);
    for (const c of checks) {
      const col = c.state === 'ok' ? statusDaily.ok : c.state === 'degraded' ? statusDaily.degraded : statusDaily.down;
      await this.db
        .insert(statusDaily)
        .values({ day, component: c.component, ok: c.state === 'ok' ? 1 : 0, degraded: c.state === 'degraded' ? 1 : 0, down: c.state === 'down' ? 1 : 0 })
        .onDuplicateKeyUpdate({ set: { [c.state]: sql`${col} + 1` } });
    }
    await this.db.delete(statusDaily).where(lt(statusDaily.day, daysBack(day, HISTORY_DAYS + 30)[0]));
    this.cache = null;
    return checks.map((c) => `${c.component} ${c.state}`).join(', ');
  }

  /** 90 days of bars per component. Gaps (no sample: app stopped) count as downtime when the setting says so. */
  async history(now: Date = new Date()) {
    const today = cairoToday(now);
    const days = daysBack(today, HISTORY_DAYS);
    const gapsAsDowntime = (await this.settings.get('security')).statusGapsAsDowntime;
    const rows = await this.db.select().from(statusDaily).where(gte(statusDaily.day, days[0]));
    const [{ first }] = await this.db.select({ first: sql<string | null>`min(${statusDaily.day})` }).from(statusDaily);
    const firstDay = first ? String(first).slice(0, 10) : null;
    const localMinutes = Math.floor((now.getTime() / 60_000 + cairoOffsetMinutes(now)) % 1440);
    const todaySlots = Math.floor(localMinutes / (SAMPLE_SECONDS / 60));
    const out: Record<string, { uptime: number | null; days: Array<{ day: string; state: ComponentState | 'none'; uptime: number | null; ok: number; degraded: number; down: number; missing: number }> }> = {};
    for (const component of STATUS_COMPONENTS) {
      let upSum = 0;
      let allSum = 0;
      const bars = days.map((day) => {
        const r = rows.find((x) => String(x.day).slice(0, 10) === day && x.component === component);
        const ok = r?.ok ?? 0;
        const degraded = r?.degraded ?? 0;
        const down = r?.down ?? 0;
        const samples = ok + degraded + down;
        // The first recorded day started part-way; before it there is no history at all.
        const expected = !firstDay || day < firstDay ? 0 : day === firstDay ? samples : day === today ? Math.max(0, todaySlots - 1) : SAMPLES_PER_DAY;
        const missing = gapsAsDowntime ? Math.max(0, expected - samples) : 0;
        const total = samples + missing;
        if (!total) return { day, state: 'none' as const, uptime: null, ok, degraded, down, missing };
        const uptime = (ok + degraded) / total;
        upSum += ok + degraded;
        allSum += total;
        const state: ComponentState = uptime < 0.95 ? 'down' : uptime < 0.999 || degraded >= 3 ? 'degraded' : 'ok';
        return { day, state, uptime: Math.round(uptime * 100_000) / 100_000, ok, degraded, down, missing };
      });
      out[component] = { uptime: allSum ? Math.round((upSum / allSum) * 100_000) / 100_000 : null, days: bars };
    }
    return out;
  }

  // ------------------------------------------------------------------ public page

  async publicStatus() {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.body;
    const [checks, history, incidents] = await Promise.all([this.checks(), this.history(), this.recentIncidents()]);
    const open = incidents.filter((i) => !i.resolvedAt);
    const components = checks.map((c) => {
      let state = c.state;
      for (const i of open) if (i.components.includes(c.component)) state = worst(state, IMPACT_STATE[i.impact]);
      return { id: c.component, state, detail: c.detail, uptime: history[c.component].uptime, days: history[c.component].days.map(({ day, state: s, uptime }) => ({ day, state: s, uptime })) };
    });
    const overall = components.reduce<ComponentState>((acc, c) => worst(acc, c.state), 'ok');
    const body = {
      overall,
      maintenance: open.some((i) => i.impact === 'MAINTENANCE'),
      checkedAt: new Date().toISOString(),
      components,
      incidents: incidents.map((i) => ({ id: i.id, title: i.title, titleAr: i.titleAr, impact: i.impact, status: i.status, components: i.components, startedAt: i.startedAt, resolvedAt: i.resolvedAt, updates: [...i.updates].reverse().map(({ byName: _b, ...u }) => u) })),
    };
    this.cache = { at: Date.now(), body };
    return body;
  }

  /** Ops view: live checks with the internal facts, plus the same history. */
  async details() {
    const [checks, history] = await Promise.all([this.checks(), this.history()]);
    return { checks, history, sampleEverySeconds: SAMPLE_SECONDS };
  }

  // ------------------------------------------------------------------ incidents

  /** Open incidents plus those resolved in the last 14 days. */
  private recentIncidents() {
    const since = new Date(Date.now() - 14 * 86_400_000);
    return this.db.select().from(statusIncidents).where(or(isNull(statusIncidents.resolvedAt), gte(statusIncidents.resolvedAt, since))).orderBy(desc(statusIncidents.startedAt)).limit(30);
  }

  async listIncidents(q: IncidentsQueryDto) {
    const [rows, [{ n }]] = await Promise.all([
      this.db.select().from(statusIncidents).orderBy(sql`${statusIncidents.resolvedAt} is null desc`, desc(statusIncidents.startedAt)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(statusIncidents),
    ]);
    return paginate(rows, Number(n), q);
  }

  private async incident(id: string): Promise<IncidentRow> {
    const [row] = await this.db.select().from(statusIncidents).where(eq(statusIncidents.id, id)).limit(1);
    if (!row) throw notFound('Incident', id);
    return row;
  }

  async createIncident(dto: CreateIncidentDto, p: Principal, meta: RequestMetaInfo) {
    const now = new Date();
    const byName = p.kind === 'user' ? p.name : null;
    const first: StatusIncidentUpdate = { at: now.toISOString(), status: 'INVESTIGATING', message: dto.message.trim(), messageAr: dto.messageAr?.trim() || dto.message.trim(), byName };
    const [{ id }] = await this.db
      .insert(statusIncidents)
      .values({
        title: dto.title.trim(), titleAr: dto.titleAr?.trim() || dto.title.trim(), impact: dto.impact, status: 'INVESTIGATING',
        components: [...new Set(dto.components)], updates: [first], startedAt: now, createdById: p.kind === 'user' ? p.userId : null,
      })
      .$returningId();
    await this.audit.record(p, { action: 'status_incident.create', entity: 'StatusIncident', entityId: id, after: { title: dto.title, impact: dto.impact, components: dto.components } }, meta);
    this.cache = null;
    return this.incident(id);
  }

  async addUpdate(id: string, dto: IncidentUpdateDto, p: Principal, meta: RequestMetaInfo) {
    const row = await this.incident(id);
    if (row.resolvedAt) throw new DomainError('INCIDENT_RESOLVED', 'This incident is already resolved — post a new one if the problem is back', 409);
    const now = new Date();
    const update: StatusIncidentUpdate = { at: now.toISOString(), status: dto.status, message: dto.message.trim(), messageAr: dto.messageAr?.trim() || dto.message.trim(), byName: p.kind === 'user' ? p.name : null };
    await this.db
      .update(statusIncidents)
      .set({ status: dto.status, updates: [...row.updates, update], resolvedAt: dto.status === 'RESOLVED' ? now : null })
      .where(eq(statusIncidents.id, id));
    await this.audit.record(p, { action: dto.status === 'RESOLVED' ? 'status_incident.resolve' : 'status_incident.update', entity: 'StatusIncident', entityId: id, before: { status: row.status }, after: { status: dto.status } }, meta);
    this.cache = null;
    return this.incident(id);
  }

  async removeIncident(id: string, p: Principal, meta: RequestMetaInfo) {
    const row = await this.incident(id);
    await this.db.delete(statusIncidents).where(eq(statusIncidents.id, id));
    await this.audit.record(p, { action: 'status_incident.delete', entity: 'StatusIncident', entityId: id, before: { title: row.title, status: row.status } }, meta);
    this.cache = null;
    return { ok: true };
  }
}
