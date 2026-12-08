import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { mkdir, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { and, count, desc, eq, inArray, isNull, like, lt, ne, or, sql } from 'drizzle-orm';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import type { Db } from '../../db/client';
import { backupRestores, backups, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import { config } from '../../config';
import { DomainError, notFound } from '../../common/errors';
import type { RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { cairoHour, cairoToday } from '../../db/helpers';
import { SettingsService } from '../settings/settings.service';
import { SecurityNotifier } from '../security/security-notifier.service';
import { SessionsService } from '../security/sessions.service';
import { RESTORE_SKIP_TABLES } from './skip-tables';
import { checkRestorable, dumpSlice, finishDump, inspectDump, listTables, RestoreError, restoreDump, sha256File, type DumpMeta } from './dump';

type BackupRow = typeof backups.$inferSelect;
type BackupKind = BackupRow['kind'];

const SLICE_BUDGET_MS = 40_000;
const FILE_RE = /^[\w.-]+\.sql\.gz$/;

const APP_VERSION: string = (() => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require(join(__dirname, '..', '..', '..', 'package.json')) as { version: string }).version;
  } catch {
    return process.env.npm_package_version ?? 'unknown';
  }
})();

/**
 * Daily database backups with restore.
 *
 * The `backups.run` job (every minute) starts one backup per Cairo day after
 * the configured hour and moves a running backup forward in slices of at most
 * 40 s, so even a large database never comes near the 120 s limit: the cursor
 * (table + last primary key) is stored on the row and the file is appended to.
 * Finished files get a SHA-256 checksum (also written next to the file as
 * `<name>.sha256`), and old ones are removed after the retention period.
 *
 * Restore is super-admin only: the checksum is verified, the file is read end
 * to end and compared with the current tables, a safety backup of the current
 * state is taken, and then the data is replaced inside one transaction.
 */
@Injectable()
export class BackupsService implements OnModuleInit {
  private readonly log = new Logger(BackupsService.name);
  readonly dir = resolve(config.uploadDir, 'backups');
  private working = false;
  private restoring = false;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jobs: JobsService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifier: SecurityNotifier,
    private readonly sessions: SessionsService,
  ) {}

  private get pool(): Pool {
    return (this.db as unknown as { $client: Pool }).$client;
  }

  onModuleInit() {
    this.jobs.register({ name: 'backups.run', everySeconds: 60, timeoutSeconds: 100, run: () => this.tick() });
    // A restore that was cut off by a restart rolled back on its own; close its record.
    void this.db
      .update(backupRestores)
      .set({ status: 'FAILED', error: 'Interrupted by an app restart — nothing was changed', completedAt: new Date() })
      .where(inArray(backupRestores.status, ['PREPARING', 'RESTORING']))
      .catch(() => undefined);
  }

  // ------------------------------------------------------------------ job

  async tick(): Promise<string> {
    if (this.restoring) return 'restore in progress';
    const [running] = await this.db.select().from(backups).where(eq(backups.status, 'RUNNING')).orderBy(backups.startedAt).limit(1);
    if (running) {
      if (Date.now() - running.startedAt.getTime() > 6 * 3_600_000) {
        await this.fail(running, 'Gave up after 6 hours');
        return `failed ${running.fileName}`;
      }
      const row = await this.advance(running.id);
      return `${row.fileName}: ${row.status.toLowerCase()} (${row.tablesDone}/${row.tables?.length ?? 0} tables, ${row.rowsTotal} rows)`;
    }
    const s = await this.settings.get('security');
    if (s.backupEnabled && cairoHour() >= s.backupHour) {
      const day = cairoToday();
      const today = await this.db.select({ status: backups.status }).from(backups).where(and(eq(backups.kind, 'SCHEDULED'), eq(backups.day, day)));
      const done = today.some((b) => b.status !== 'FAILED');
      if (!done && today.length < 3) {
        const created = await this.create('SCHEDULED', null, day);
        const row = await this.advance(created.id);
        return `started ${row.fileName}: ${row.status.toLowerCase()}`;
      }
    }
    const pruned = await this.prune(s.backupRetentionDays);
    return pruned ? `idle, removed ${pruned} old backup(s)` : 'idle';
  }

  // ------------------------------------------------------------------ dump

  private async schemaVersion(): Promise<string> {
    try {
      const [rows] = await this.pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n, MAX(created_at) AS latest FROM `__drizzle_migrations`');
      return `${rows[0].n}:${rows[0].latest}`;
    } catch {
      return 'unknown';
    }
  }

  async create(kind: BackupKind, createdById: string | null, day: string | null = null): Promise<BackupRow> {
    const [busy] = await this.db.select({ id: backups.id }).from(backups).where(eq(backups.status, 'RUNNING')).limit(1);
    if (busy) throw new DomainError('BACKUP_IN_PROGRESS', 'A backup is already running — wait for it to finish', HttpStatus.CONFLICT);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const now = new Date();
    // The timestamp in the name doubles as the restore confirmation code, so it has to be unique.
    let fileName = '';
    for (let bump = 0; ; bump++) {
      const stamp = new Date(now.getTime() + bump * 1000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      fileName = `goturtle-${stamp}-${kind.toLowerCase().replace('_', '-')}.sql.gz`;
      const [taken] = await this.db.select({ id: backups.id }).from(backups).where(like(backups.fileName, `goturtle-${stamp}-%`)).limit(1);
      if (!taken) break;
    }
    const [row] = await this.db
      .insert(backups)
      .values({ fileName, kind, status: 'RUNNING', day, tables: await listTables(this.pool), cursor: null, startedAt: now, appVersion: APP_VERSION, schemaVersion: await this.schemaVersion(), createdById })
      .$returningId();
    return this.get(row.id);
  }

  async get(id: string): Promise<BackupRow> {
    const [row] = await this.db.select().from(backups).where(eq(backups.id, id)).limit(1);
    if (!row) throw notFound('Backup', id);
    return row;
  }

  private path(fileName: string): string {
    if (!FILE_RE.test(fileName) || basename(fileName) !== fileName) throw new DomainError('NOT_FOUND', 'Backup file not found', HttpStatus.NOT_FOUND);
    return join(this.dir, fileName);
  }

  /** Runs one slice of a RUNNING backup (no-op when another slice is in flight). */
  async advance(id: string, opts: { budgetMs?: number; batchRows?: number } = {}): Promise<BackupRow> {
    if (this.working) return this.get(id);
    this.working = true;
    try {
      const now = new Date();
      const [claim] = (await this.db
        .update(backups)
        .set({ leaseUntil: new Date(now.getTime() + 150_000) })
        .where(and(eq(backups.id, id), eq(backups.status, 'RUNNING'), or(isNull(backups.leaseUntil), lt(backups.leaseUntil, now))))) as unknown as [{ affectedRows: number }];
      if (claim.affectedRows !== 1) return this.get(id);
      const row = await this.get(id);
      const file = this.path(row.fileName);
      try {
        // Drop anything a crashed slice wrote after the last recorded position.
        if (row.slices === 0) await rm(file, { force: true });
        else await truncate(file, row.sizeBytes);
        const tables = row.tables ?? [];
        const [dbName] = await this.pool.query<RowDataPacket[]>('SELECT DATABASE() AS name');
        const meta: DumpMeta = { createdAt: row.startedAt.toISOString(), database: String(dbName[0].name), appVersion: row.appVersion ?? APP_VERSION, schemaVersion: row.schemaVersion ?? 'unknown' };
        const result = await dumpSlice(this.pool, file, tables, row.slices === 0 ? null : row.cursor, meta, { budgetMs: opts.budgetMs ?? SLICE_BUDGET_MS, batchRows: opts.batchRows });
        const rowsTotal = row.rowsTotal + result.rows;
        if (result.cursor) {
          await this.db
            .update(backups)
            .set({ cursor: result.cursor, tablesDone: result.tablesDone, rowsTotal, slices: row.slices + 1, sizeBytes: (await stat(file)).size, leaseUntil: null })
            .where(eq(backups.id, id));
        } else {
          await finishDump(file, { tables: tables.length, rows: rowsTotal });
          const checksum = await sha256File(file);
          await writeFile(`${file}.sha256`, `${checksum}  ${row.fileName}\n`, { mode: 0o600 });
          await this.db
            .update(backups)
            .set({ status: 'COMPLETED', cursor: null, tablesDone: tables.length, rowsTotal, slices: row.slices + 1, sizeBytes: (await stat(file)).size, checksum, completedAt: new Date(), leaseUntil: null })
            .where(eq(backups.id, id));
        }
      } catch (err) {
        this.log.error(`backup ${row.fileName} failed`, err instanceof Error ? err.stack : String(err));
        await this.fail(row, err instanceof Error ? err.message : String(err));
      }
      return await this.get(id);
    } finally {
      this.working = false;
    }
  }

  private async fail(row: BackupRow, message: string) {
    await this.db.update(backups).set({ status: 'FAILED', error: message.slice(0, 1000), completedAt: new Date(), leaseUntil: null }).where(eq(backups.id, row.id));
    await rm(this.path(row.fileName), { force: true }).catch(() => undefined);
    await this.notifier.toRoles(['SUPER_ADMIN'], {
      template: 'security_backup_failed',
      email: true,
      data: { backupId: row.id },
      en: { title: 'Database backup failed', body: `The backup ${row.fileName} did not finish: ${message.slice(0, 200)}. Open Settings → Security → Backups and run one manually.` },
      ar: { title: 'فشل النسخ الاحتياطي لقاعدة البيانات', body: `النسخة ${row.fileName} ماكملتش: ${message.slice(0, 200)}. افتح الإعدادات ← الأمان ← النسخ الاحتياطي وشغّل نسخة يدوياً.` },
    });
  }

  /** Runs slices back to back until the backup is finished or failed. */
  async runToCompletion(id: string, opts: { budgetMs?: number; batchRows?: number } = {}): Promise<BackupRow> {
    let slices = -1;
    for (let guard = 0; guard < 100_000; guard++) {
      const row = await this.advance(id, opts);
      if (row.status !== 'RUNNING') return row;
      // No progress = another runner holds the slice; wait instead of spinning.
      if (row.slices === slices) await new Promise((r) => setTimeout(r, 500));
      slices = row.slices;
    }
    return this.get(id);
  }

  /** "Back up now": the first slice runs inside the request, the rest continues in the background. */
  async backupNow(actor: Principal, meta: RequestMetaInfo) {
    const created = await this.create('MANUAL', actor.kind === 'user' ? actor.userId : null);
    await this.audit.record(actor, { action: 'backup.create', entity: 'Backup', entityId: created.id, after: { fileName: created.fileName } }, meta);
    const row = await this.advance(created.id, { budgetMs: 20_000 });
    if (row.status === 'RUNNING') void this.runToCompletion(row.id).catch(() => undefined);
    return this.present(row);
  }

  // ------------------------------------------------------------------ catalogue

  private phrase(row: BackupRow): string {
    return `RESTORE ${/(\d{8}-\d{6})/.exec(row.fileName)?.[1] ?? row.id.slice(-8).toUpperCase()}`;
  }

  private present(row: BackupRow, creators?: Map<string, string>) {
    const { cursor: _c, tables, leaseUntil: _l, ...rest } = row;
    void _c;
    void _l;
    return {
      ...rest,
      tablesTotal: tables?.length ?? 0,
      durationSeconds: row.completedAt ? Math.round((row.completedAt.getTime() - row.startedAt.getTime()) / 1000) : null,
      createdByName: row.createdById ? (creators?.get(row.createdById) ?? null) : null,
      restorable: row.status === 'COMPLETED' && !!row.checksum,
      confirmationPhrase: this.phrase(row),
    };
  }

  /** Files that are in the folder but not in the table (e.g. after the database itself was lost) are adopted. */
  private async adoptFiles(): Promise<void> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((n) => FILE_RE.test(n));
    } catch {
      return;
    }
    if (!names.length) return;
    const known = new Set((await this.db.select({ fileName: backups.fileName }).from(backups).where(inArray(backups.fileName, names))).map((r) => r.fileName));
    for (const name of names) {
      if (known.has(name)) continue;
      const file = join(this.dir, name);
      const info = await stat(file);
      // A file that is still being written by another process is left alone.
      if (Date.now() - info.mtimeMs < 5 * 60_000) continue;
      const sidecar = await readFile(`${file}.sha256`, 'utf8').catch(() => '');
      const checksum = /^([0-9a-f]{64})\b/.exec(sidecar.trim())?.[1] ?? null;
      await this.db
        .insert(backups)
        .values({ fileName: name, kind: 'FOUND', status: 'COMPLETED', sizeBytes: info.size, checksum, startedAt: info.mtime, completedAt: info.mtime })
        .onDuplicateKeyUpdate({ set: { fileName: name } });
    }
  }

  async list() {
    await this.adoptFiles();
    const s = await this.settings.get('security');
    const rows = await this.db.select().from(backups).orderBy(desc(backups.startedAt)).limit(200);
    const creatorIds = [...new Set(rows.map((r) => r.createdById).filter((v): v is string => !!v))];
    const creators = new Map(
      creatorIds.length ? (await this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, creatorIds))).map((u) => [u.id, u.name] as const) : [],
    );
    const lastGood = rows.find((r) => r.status === 'COMPLETED');
    const [{ bytes }] = await this.db.select({ bytes: sql<number>`coalesce(sum(${backups.sizeBytes}), 0)`.mapWith(Number) }).from(backups).where(eq(backups.status, 'COMPLETED'));
    return {
      data: rows.map((r) => this.present(r, creators)),
      summary: {
        enabled: s.backupEnabled,
        hour: s.backupHour,
        retentionDays: s.backupRetentionDays,
        lastSuccessAt: lastGood?.completedAt ?? null,
        lastSuccessAgeHours: lastGood?.completedAt ? Math.floor((Date.now() - lastGood.completedAt.getTime()) / 3_600_000) : null,
        totalBytes: bytes,
        running: rows.some((r) => r.status === 'RUNNING'),
        restore: await this.latestRestore(),
      },
    };
  }

  async fileFor(id: string, actor: Principal, meta: RequestMetaInfo) {
    const row = await this.get(id);
    if (row.status !== 'COMPLETED') throw new DomainError('BACKUP_NOT_READY', 'This backup is not finished', HttpStatus.CONFLICT);
    const file = this.path(row.fileName);
    const info = await stat(file).catch(() => null);
    if (!info) throw new DomainError('BACKUP_FILE_MISSING', 'The backup file is no longer on the server', HttpStatus.GONE);
    await this.audit.record(actor, { action: 'backup.download', entity: 'Backup', entityId: id, after: { fileName: row.fileName } }, meta);
    return { file, fileName: row.fileName, size: info.size };
  }

  async remove(id: string, actor: Principal, meta: RequestMetaInfo) {
    const row = await this.get(id);
    if (row.status === 'RUNNING') throw new DomainError('BACKUP_IN_PROGRESS', 'This backup is still running', HttpStatus.CONFLICT);
    await this.deleteRow(row);
    await this.audit.record(actor, { action: 'backup.delete', entity: 'Backup', entityId: id, before: { fileName: row.fileName, startedAt: row.startedAt } }, meta);
    return { ok: true };
  }

  private async deleteRow(row: BackupRow) {
    const file = this.path(row.fileName);
    await rm(file, { force: true }).catch(() => undefined);
    await rm(`${file}.sha256`, { force: true }).catch(() => undefined);
    await this.db.delete(backups).where(eq(backups.id, row.id));
  }

  /** Removes backups older than the retention period; the newest good one is always kept. */
  async prune(retentionDays: number): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
    const [newest] = await this.db.select({ id: backups.id }).from(backups).where(eq(backups.status, 'COMPLETED')).orderBy(desc(backups.startedAt)).limit(1);
    const old = await this.db
      .select()
      .from(backups)
      .where(and(lt(backups.startedAt, cutoff), ne(backups.status, 'RUNNING'), newest ? ne(backups.id, newest.id) : undefined))
      .limit(50);
    for (const row of old) await this.deleteRow(row);
    return old.length;
  }

  // ------------------------------------------------------------------ restore

  async latestRestore() {
    const [row] = await this.db.select().from(backupRestores).orderBy(desc(backupRestores.startedAt)).limit(1);
    return row ?? null;
  }

  /**
   * Validates everything that can be validated up front (phrase, checksum,
   * file structure, schema fit), then restores in the background. Poll
   * GET /backups/restores/latest for the outcome.
   */
  async requestRestore(id: string, confirmation: string, actor: Principal, meta: RequestMetaInfo) {
    const row = await this.get(id);
    if (row.status !== 'COMPLETED') throw new DomainError('BACKUP_NOT_READY', 'This backup is not finished', HttpStatus.CONFLICT);
    const phrase = this.phrase(row);
    if (confirmation.trim() !== phrase) throw new DomainError('CONFIRMATION_MISMATCH', `Type "${phrase}" exactly to confirm the restore`, HttpStatus.BAD_REQUEST, { phrase });
    const [{ n }] = await this.db.select({ n: count() }).from(backupRestores).where(inArray(backupRestores.status, ['PREPARING', 'RESTORING']));
    if (this.restoring || Number(n) > 0) throw new DomainError('RESTORE_IN_PROGRESS', 'A restore is already running', HttpStatus.CONFLICT);
    const [busy] = await this.db.select({ id: backups.id }).from(backups).where(eq(backups.status, 'RUNNING')).limit(1);
    if (busy) throw new DomainError('BACKUP_IN_PROGRESS', 'A backup is running — wait for it to finish, then restore', HttpStatus.CONFLICT);

    const file = this.path(row.fileName);
    if (!(await stat(file).catch(() => null))) throw new DomainError('BACKUP_FILE_MISSING', 'The backup file is no longer on the server', HttpStatus.GONE);
    if (!row.checksum) throw new DomainError('BACKUP_UNVERIFIED', 'This file has no checksum, so it cannot be verified. Import it with phpMyAdmin instead.', HttpStatus.CONFLICT);
    const actual = await sha256File(file);
    if (actual !== row.checksum) {
      await this.audit.record(actor, { action: 'backup.restore_refused', entity: 'Backup', entityId: id, after: { reason: 'CHECKSUM_MISMATCH', fileName: row.fileName } }, meta);
      throw new DomainError('CHECKSUM_MISMATCH', 'The backup file does not match its checksum — it was changed or damaged after it was written. Nothing was restored.', HttpStatus.CONFLICT);
    }
    try {
      await checkRestorable(this.pool, await inspectDump(file), new Set(RESTORE_SKIP_TABLES));
    } catch (err) {
      if (err instanceof RestoreError) throw new DomainError(err.code, err.message, HttpStatus.CONFLICT, err.details);
      throw err;
    }

    const [created] = await this.db
      .insert(backupRestores)
      .values({ backupId: id, fileName: row.fileName, status: 'PREPARING', requestedById: actor.kind === 'user' ? actor.userId : null, requestedByName: actor.name, startedAt: new Date() })
      .$returningId();
    await this.audit.record(actor, { action: 'backup.restore_start', entity: 'Backup', entityId: id, after: { fileName: row.fileName, restoreId: created.id } }, meta);
    this.restoring = true;
    const done = this.performRestore(created.id, row, actor, meta).finally(() => {
      this.restoring = false;
    });
    void done.catch(() => undefined);
    const [restore] = await this.db.select().from(backupRestores).where(eq(backupRestores.id, created.id)).limit(1);
    return { restore, done };
  }

  private async performRestore(restoreId: string, row: BackupRow, actor: Principal, meta: RequestMetaInfo): Promise<void> {
    const setRestore = (patch: Partial<typeof backupRestores.$inferInsert>) => this.db.update(backupRestores).set(patch).where(eq(backupRestores.id, restoreId));
    try {
      // 1. A way back: snapshot the current state first.
      const safety = await this.create('PRE_RESTORE', actor.kind === 'user' ? actor.userId : null);
      const finished = await this.runToCompletion(safety.id);
      if (finished.status !== 'COMPLETED') throw new Error(`The safety backup failed (${finished.error ?? 'unknown error'}) — nothing was restored`);
      await setRestore({ safetyBackupId: safety.id, status: 'RESTORING' });

      // 2. Replace the data in one transaction.
      let lastWrite = 0;
      const result = await restoreDump(this.pool, this.path(row.fileName), {
        skipTables: RESTORE_SKIP_TABLES,
        onProgress: async (p) => {
          if (Date.now() - lastWrite < 2000) return;
          lastWrite = Date.now();
          await setRestore({ tablesRestored: p.tables, rowsRestored: p.rows });
        },
      });
      await setRestore({ status: 'COMPLETED', tablesRestored: result.tables, rowsRestored: result.rows, completedAt: new Date() });

      // 3. Everything cached in memory is from before the restore.
      this.settings.invalidate();
      this.sessions.clearCache();
      const [stillThere] = actor.kind === 'user' ? await this.db.select({ id: users.id }).from(users).where(eq(users.id, actor.userId)).limit(1) : [];
      await this.audit.record(stillThere ? actor : null, { action: 'backup.restore', entity: 'Backup', entityId: row.id, after: { fileName: row.fileName, requestedBy: actor.name, tables: result.tables, rows: result.rows, safetyBackupId: safety.id } }, meta);
      await this.notifier.toRoles(['SUPER_ADMIN'], {
        template: 'security_restore_done',
        email: true,
        en: { title: 'Database restored', body: `${actor.name} restored the database from ${row.fileName} (${result.rows} rows). The state from just before the restore was saved as ${safety.fileName}.` },
        ar: { title: 'تم استرجاع قاعدة البيانات', body: `${actor.name} رجّع قاعدة البيانات من ${row.fileName} (${result.rows} صف). الحالة اللي كانت قبل الاسترجاع محفوظة في ${safety.fileName}.` },
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.log.error(`restore of ${row.fileName} failed: ${message}`, err instanceof Error ? err.stack : undefined);
      await setRestore({ status: 'FAILED', error: message.slice(0, 1000), completedAt: new Date() }).catch(() => undefined);
      await this.audit.record(actor, { action: 'backup.restore_failed', entity: 'Backup', entityId: row.id, after: { fileName: row.fileName, error: message.slice(0, 300) } }, meta);
      throw err;
    }
  }
}
