/* eslint-disable no-console */
import type { INestApplicationContext } from '@nestjs/common';
import { count, eq, lt, sql } from 'drizzle-orm';
import { ROLE_PERMISSIONS, type UserRole } from '@goturtle/shared';
import type { Db } from '../client';
import { apiKeys, authSessions, errorEvents, loginAttempts, statusDaily, statusIncidents, users } from '../schema';
import { DB } from '../../core/database.module';
import { newId } from '../columns';
import { cairoOffsetMinutes, cairoToday } from '../helpers';
import type { Principal } from '../../common/principal';
import { ApiKeysService } from '../../modules/api-keys/api-keys.service';
import { ErrorEventsService } from '../../modules/security/error-events.service';
import { LoginProtectionService } from '../../modules/security/login-protection.service';
import { SessionsService } from '../../modules/security/sessions.service';
import { StatusService } from '../../modules/status/status.service';

const DAY = 86_400_000;
const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

function principal(u: typeof users.$inferSelect): Principal {
  const brand = u.brandId !== null;
  return { kind: 'user', userId: u.id, name: u.name, role: u.role, actorType: brand ? 'BRAND' : 'STAFF', brandId: u.brandId, courierId: null, hubId: null, permissions: ROLE_PERMISSIONS[u.role as UserRole] };
}

/** Deterministic pseudo-random in [0, 1) so the 90-day bars look the same on every seed. */
const noise = (i: number) => {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * v1.2 security demo: 90 days of status-page history with two bad days, a
 * resolved incident, a couple of error events (one HTTP, one failed job), a
 * locked unknown sign-in and extra signed-in devices for the ops manager.
 * Goes through the real services where they exist; each part is skipped
 * once its data is there, so the step is idempotent.
 */
export async function seedSecurityDemo(app: INestApplicationContext): Promise<void> {
  const db = app.get<Db>(DB);
  const [admin] = await db.select().from(users).where(eq(users.role, 'SUPER_ADMIN')).limit(1);
  if (!admin) return;
  const META = { ip: '127.0.0.1', userAgent: 'security-demo' };
  const done: string[] = [];

  // ---------------------------------------------------------------- status history (89 past days)
  // Only past days count: the status.sample job may already have written today's row while the seed runs.
  const today = cairoToday();
  const [{ n: daily }] = await db.select({ n: count() }).from(statusDaily).where(lt(statusDaily.day, today));
  if (!Number(daily)) {
    const base = new Date(`${today}T12:00:00Z`).getTime();
    const rows: Array<typeof statusDaily.$inferInsert> = [];
    for (let i = 89; i >= 1; i--) {
      const day = new Date(base - i * DAY).toISOString().slice(0, 10);
      for (const component of ['api', 'database', 'jobs', 'notifications']) {
        let ok = 288;
        let degraded = 0;
        let down = 0;
        if (i === 41 && component !== 'notifications') { ok = 270; down = 18; } // 90-minute hosting outage
        if (i === 12 && component === 'notifications') { ok = 230; degraded = 58; } // SMS gateway slow
        if (component === 'jobs' && noise(i) > 0.93) { ok = 284; degraded = 4; }
        if (noise(i * 7) > 0.97) ok -= 3; // the odd missed sample
        rows.push({ day, component, ok, degraded, down });
      }
    }
    await db.insert(statusDaily).values(rows);
    done.push('status history');
  }
  // Today so far: a demo database counts as up since midnight, otherwise the hours before
  // the seed (or the last restart) show today's bar as downtime. Topped up on every seed.
  const now = new Date();
  const slots = Math.max(1, Math.floor(((now.getTime() / 60_000 + cairoOffsetMinutes(now)) % 1440) / 5) - 1);
  await db
    .insert(statusDaily)
    .values(['api', 'database', 'jobs', 'notifications'].map((component) => ({ day: today, component, ok: slots, degraded: 0, down: 0 })))
    .onDuplicateKeyUpdate({ set: { ok: sql`greatest(${statusDaily.ok}, ${slots} - ${statusDaily.degraded} - ${statusDaily.down})` } });

  // ---------------------------------------------------------------- incidents
  const [{ n: incidents }] = await db.select({ n: count() }).from(statusIncidents);
  if (!Number(incidents)) {
    const status = app.get(StatusService);
    const p = principal(admin);
    const i = await status.createIncident(
      { title: 'SMS delivery codes delayed', titleAr: 'أكواد التسليم بالرسايل متأخرة', impact: 'MAJOR', components: ['notifications'], message: 'Customers are receiving delivery codes late. We are checking with the SMS gateway.', messageAr: 'العملاء بيستلموا أكواد التسليم متأخر. بنراجع مع شركة الرسايل.' },
      p, META,
    );
    await status.addUpdate(i.id, { status: 'MONITORING', message: 'Traffic was moved to the backup gateway. Codes are arriving within a minute.', messageAr: 'حوّلنا الرسايل على البوابة الاحتياطية. الأكواد بتوصل في أقل من دقيقة.' }, p, META);
    const resolved = await status.addUpdate(i.id, { status: 'RESOLVED', message: 'The main gateway is healthy again and all codes are on time.', messageAr: 'البوابة الأساسية رجعت تمام وكل الأكواد بتوصل في ميعادها.' }, p, META);
    // Place it on the day of the bad bar (12 days ago).
    const shift = 12 * DAY;
    await db
      .update(statusIncidents)
      .set({
        startedAt: new Date(resolved.startedAt.getTime() - shift),
        resolvedAt: new Date(resolved.resolvedAt!.getTime() - shift + 3 * 3_600_000),
        updates: resolved.updates.map((u, k) => ({ ...u, at: new Date(new Date(u.at).getTime() - shift + k * 1.5 * 3_600_000).toISOString() })),
      })
      .where(eq(statusIncidents.id, i.id));
    done.push('incident');
  }

  // ---------------------------------------------------------------- error events
  const [{ n: errors }] = await db.select({ n: count() }).from(errorEvents);
  if (!Number(errors)) {
    const svc = app.get(ErrorEventsService);
    const http = await svc.record({
      kind: 'HTTP', error: new TypeError("Cannot read properties of undefined (reading 'zoneId')"), method: 'POST', route: '/api/v1/orders/bulk', path: '/api/v1/orders/bulk', statusCode: 500,
      context: { handler: 'OrdersController.bulk', bodyKeys: ['rows'] }, at: new Date(Date.now() - 3 * DAY),
    });
    if (http) {
      for (let k = 0; k < 3; k++) await svc.record({ kind: 'HTTP', error: new TypeError("Cannot read properties of undefined (reading 'zoneId')"), method: 'POST', route: '/api/v1/orders/bulk', path: '/api/v1/orders/bulk', statusCode: 500, at: new Date(Date.now() - (2 - k * 0.5) * DAY) });
      await svc.setStatus(http.id, 'RESOLVED', 'Rows without an area now get a clear validation message.', principal(admin), META);
    }
    const job = Object.assign(new Error('webhook delivery to https://shop.example/hooks timed out after 10000 ms'), { name: 'JobFailed' });
    job.stack = undefined;
    await svc.record({ kind: 'JOB', error: job, jobName: 'webhooks.deliver', at: new Date(Date.now() - 2 * 3_600_000) });
    await svc.record({ kind: 'JOB', error: job, jobName: 'webhooks.deliver', at: new Date(Date.now() - 40 * 60_000) });
    done.push('error events');
  }

  // ---------------------------------------------------------------- a locked unknown sign-in
  const [{ n: attempts }] = await db.select({ n: count() }).from(loginAttempts);
  if (!Number(attempts)) {
    const protection = app.get(LoginProtectionService);
    const account = protection.account(null, '+201099999999');
    for (let k = 0; k < 5; k++) {
      await protection.recordFailure(account, { ip: '203.0.113.7', userAgent: UA.android }, 'UNKNOWN_ACCOUNT').catch(() => undefined);
    }
    done.push('lockout');
  }

  // ---------------------------------------------------------------- extra devices for the ops manager
  const [ops] = await db.select().from(users).where(eq(users.role, 'OPS_MANAGER')).limit(1);
  if (ops) {
    const [{ n: sessions }] = await db.select({ n: count() }).from(authSessions).where(eq(authSessions.userId, ops.id));
    if (!Number(sessions)) {
      const sessionsSvc = app.get(SessionsService);
      await sessionsSvc.start(ops, newId(), { ip: '41.33.12.80', userAgent: UA.windows });
      await sessionsSvc.start(ops, newId(), { ip: '156.204.77.19', userAgent: UA.iphone });
      done.push('sessions');
    }
  }

  // ---------------------------------------------------------------- an API key due for rotation
  const [owner] = await db.select().from(users).where(eq(users.role, 'BRAND_OWNER')).limit(1);
  if (owner?.brandId) {
    const NAME = 'Warehouse stock sync';
    const [existing] = await db.select({ id: apiKeys.id }).from(apiKeys).where(eq(apiKeys.name, NAME)).limit(1);
    if (!existing) {
      const created = await app.get(ApiKeysService).create(owner.brandId, { name: NAME, scopes: ['orders.read'] }, principal(owner), META);
      await db.update(apiKeys).set({ createdAt: new Date(Date.now() - 118 * DAY) }).where(eq(apiKeys.id, created.id));
      done.push('old API key');
    }
  }

  if (done.length) console.log(`  security: ${done.join(', ')}`);
}
