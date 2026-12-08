import { appendFile, copyFile, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { and, desc, eq } from 'drizzle-orm';
import { createConnection, createPool, type Pool, type RowDataPacket } from 'mysql2/promise';
import { auditLogs, backupRestores, backups, brands } from '../src/db/schema';
import { runMigrations } from '../src/db/migrate';
import { BackupsService } from '../src/modules/backups/backups.service';
import { inspectDump, readDumpLines, RestoreError, restoreDump, sha256File } from '../src/modules/backups/dump';
import { RESTORE_SKIP_TABLES } from '../src/modules/backups/skip-tables';
import { createTestApp, type TestContext } from './helpers';
import { resetSecurityState, setSecurity } from './security-factories';

const API = '/api/v1';
const sourceUrl = new URL(process.env.DATABASE_URL!);
const scratchName = `${sourceUrl.pathname.slice(1)}_restore`;
const scratchUrl = (() => {
  const u = new URL(sourceUrl.toString());
  u.pathname = `/${scratchName}`;
  return u.toString();
})();

describe('Security — backups and restore (e2e)', () => {
  let t: TestContext;
  let svc: BackupsService;
  let sourcePool: Pool;
  let scratch: Pool;

  const adminConn = () =>
    createConnection({ host: sourceUrl.hostname, port: Number(sourceUrl.port || 3306), user: decodeURIComponent(sourceUrl.username), password: decodeURIComponent(sourceUrl.password) });

  beforeAll(async () => {
    t = await createTestApp();
    svc = t.app.get(BackupsService);
    await rm(svc.dir, { recursive: true, force: true });
    await t.db.delete(backups);
    await t.db.delete(backupRestores);
    await resetSecurityState(t, []);
    await setSecurity(t, { backupEnabled: false });

    // A second, empty database with the same schema: the restore target.
    const admin = await adminConn();
    await admin.query(`DROP DATABASE IF EXISTS \`${scratchName}\``);
    await admin.query(`CREATE DATABASE \`${scratchName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.end();
    await runMigrations(scratchUrl);
    const opts = { connectionLimit: 2, timezone: 'Z', dateStrings: true, charset: 'utf8mb4_unicode_ci' };
    scratch = createPool({ uri: scratchUrl.replace('localhost', '127.0.0.1'), ...opts });
    sourcePool = createPool({ uri: sourceUrl.toString().replace('localhost', '127.0.0.1'), ...opts });
  }, 60_000);

  afterAll(async () => {
    await scratch?.end();
    await sourcePool?.end();
    const admin = await adminConn();
    await admin.query(`DROP DATABASE IF EXISTS \`${scratchName}\``);
    await admin.end();
    await setSecurity(t, { backupEnabled: true, backupHour: 3, backupRetentionDays: 14 });
    await rm(svc.dir, { recursive: true, force: true });
    await t.close();
  });

  const rowsOf = async (pool: Pool, table: string) => (await pool.query<RowDataPacket[]>(`SELECT * FROM \`${table}\` ORDER BY 1, 2`))[0];
  const countOf = async (pool: Pool, table: string) => Number((await pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM \`${table}\``))[0][0].n);
  const STABLE = ['users', 'brands', 'zones', 'hubs', 'couriers', 'pricing_rules', 'system_settings', 'courier_zones', 'ledger_accounts'];
  let backupId: string;
  let file: string;

  it('is limited to administrators', async () => {
    for (const who of ['ops', 'finance', 'brandNile', 'hero1'] as const) {
      const as = await t.as(who);
      expect((await as.get(`${API}/backups`)).status).toBe(403);
      expect((await as.post(`${API}/backups`)).status).toBe(403);
    }
    expect((await t.http().get(`${API}/backups`)).status).toBe(401);
  });

  it('"Back up now" writes a compressed dump of every table with a checksum', async () => {
    const admin = await t.as('admin');
    const res = await admin.post(`${API}/backups`);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: 'MANUAL', status: 'COMPLETED', restorable: true });
    expect(res.body.fileName).toMatch(/^goturtle-\d{8}-\d{6}-manual\.sql\.gz$/);
    expect(res.body.confirmationPhrase).toMatch(/^RESTORE \d{8}-\d{6}$/);
    expect(res.body.sizeBytes).toBeGreaterThan(1000);
    expect(res.body.rowsTotal).toBeGreaterThan(100);
    backupId = res.body.id;
    file = join(svc.dir, res.body.fileName);

    // checksum on the row = sidecar file = the real file
    const actual = await sha256File(file);
    expect(res.body.checksum).toBe(actual);
    expect(await readFile(`${file}.sha256`, 'utf8')).toBe(`${actual}  ${res.body.fileName}\n`);
    expect((await stat(file)).size).toBe(res.body.sizeBytes);

    // every table of the database is in the file
    const [tables] = await sourcePool.query<RowDataPacket[]>("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
    const summary = await inspectDump(file);
    expect(summary.tables.map((x) => x.name).sort()).toEqual(tables.map((r) => String(r.name)).sort());
    expect(res.body.tablesTotal).toBe(tables.length);
    expect(summary.rows).toBe(res.body.rowsTotal);
    expect(summary.meta.database).toBe(sourceUrl.pathname.slice(1));

    // one statement per line, importable as plain SQL
    let inserts = 0;
    for await (const line of readDumpLines(file)) {
      expect(/^(-- |SET |DROP TABLE IF EXISTS `|CREATE TABLE `|INSERT INTO `)/.test(line)).toBe(true);
      if (line.startsWith('INSERT INTO ')) inserts++;
    }
    expect(inserts).toBeGreaterThan(10);

    const list = await admin.get(`${API}/backups`);
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toMatchObject({ id: backupId, status: 'COMPLETED', createdByName: 'GoTurtle Admin' });
    expect(list.body.summary).toMatchObject({ enabled: false, running: false });
    expect(list.body.summary.lastSuccessAt).toBeTruthy();
    expect(JSON.stringify(list.body)).not.toContain('"cursor"');
    const [audit] = await t.db.select().from(auditLogs).where(and(eq(auditLogs.action, 'backup.create'), eq(auditLogs.entityId, backupId))).limit(1);
    expect(audit).toBeTruthy();
  });

  it('restores into a scratch database: same rows, byte for byte', async () => {
    const result = await restoreDump(scratch, file, { skipTables: RESTORE_SKIP_TABLES });
    expect(result.rows).toBeGreaterThan(100);
    for (const table of STABLE) {
      const [a, b] = await Promise.all([rowsOf(sourcePool, table), rowsOf(scratch, table)]);
      expect(b.length).toBeGreaterThan(0);
      expect(b).toEqual(a);
    }
    // Arabic text, JSON and millisecond timestamps survive
    const [[zone]] = await scratch.query<RowDataPacket[]>('SELECT nameAr FROM zones WHERE nameAr IS NOT NULL LIMIT 1');
    expect(String(zone.nameAr)).toMatch(/[؀-ۿ]/);
    // skipped tables are left alone
    expect(await countOf(scratch, 'backups')).toBe(0);
    expect(await countOf(scratch, '__drizzle_migrations')).toBe(await countOf(sourcePool, '__drizzle_migrations'));

    // restoring twice gives the same result (old rows are replaced, not duplicated)
    const again = await restoreDump(scratch, file, { skipTables: RESTORE_SKIP_TABLES });
    expect(again.rows).toBe(result.rows);
    expect(await countOf(scratch, 'users')).toBe(await countOf(sourcePool, 'users'));
  });

  it('a broken file changes nothing: incomplete, tampered and failing dumps roll back', async () => {
    const usersBefore = await rowsOf(scratch, 'users');
    const lines: string[] = [];
    for await (const line of readDumpLines(file)) lines.push(line);
    const write = (name: string, content: string[]) => writeFile(join(svc.dir, name), gzipSync(Buffer.from(content.join('\n') + '\n')));

    // cut off before the closing marker
    await write('cut.tmp', lines.slice(0, Math.floor(lines.length / 2)));
    await expect(restoreDump(scratch, join(svc.dir, 'cut.tmp'))).rejects.toMatchObject({ code: 'INCOMPLETE_BACKUP' });
    // not a backup at all
    await writeFile(join(svc.dir, 'junk.tmp'), 'hello');
    await expect(restoreDump(scratch, join(svc.dir, 'junk.tmp'))).rejects.toBeInstanceOf(RestoreError);
    // a table the current schema does not have
    await write('ghost.tmp', lines.map((l) => (l.startsWith('-- table zones ') ? l.replace('{"columns":[', '{"columns":["ghostColumn",') : l)));
    await expect(restoreDump(scratch, join(svc.dir, 'ghost.tmp'))).rejects.toMatchObject({ code: 'SCHEMA_MISMATCH' });
    // a statement for another table smuggled in
    const firstZones = lines.findIndex((l) => l.startsWith('INSERT INTO `zones`'));
    const smuggled = [...lines];
    smuggled.splice(firstZones, 0, 'INSERT INTO `users` (`id`) VALUES (\'x\');');
    await write('smuggled.tmp', smuggled);
    await expect(restoreDump(scratch, join(svc.dir, 'smuggled.tmp'))).rejects.toMatchObject({ code: 'UNEXPECTED_STATEMENT' });
    // fails half-way (duplicate key near the end) → the transaction rolls back
    const dup = [...lines];
    const lastInsert = dup.map((l, i) => (l.startsWith('INSERT INTO `zones`') ? i : -1)).filter((i) => i >= 0).pop()!;
    dup.splice(lastInsert + 1, 0, dup[lastInsert]);
    await write('dup.tmp', dup);
    await expect(restoreDump(scratch, join(svc.dir, 'dup.tmp'), { skipTables: RESTORE_SKIP_TABLES })).rejects.toThrow(/Duplicate entry/);

    expect(await rowsOf(scratch, 'users')).toEqual(usersBefore);
    expect(await countOf(scratch, 'zones')).toBe(await countOf(sourcePool, 'zones'));
    for (const name of ['cut.tmp', 'junk.tmp', 'ghost.tmp', 'smuggled.tmp', 'dup.tmp']) await rm(join(svc.dir, name));
  });

  it('continues a large backup across job ticks and repairs a slice that crashed', async () => {
    const created = await svc.create('MANUAL', null);
    let row = await svc.advance(created.id, { budgetMs: 0, batchRows: 25 });
    expect(row.status).toBe('RUNNING');
    expect(row.slices).toBe(1);
    expect(row.cursor).toBeTruthy();
    // a second backup cannot start meanwhile
    await expect(svc.create('MANUAL', null)).rejects.toMatchObject({ code: 'BACKUP_IN_PROGRESS' });
    expect((await (await t.as('admin')).post(`${API}/backups`)).status).toBe(409);

    row = await svc.advance(created.id, { budgetMs: 0, batchRows: 25 });
    // simulate a crash that left half-written bytes after the recorded position
    await appendFile(join(svc.dir, row.fileName), Buffer.from('garbage-from-a-crashed-slice'));
    for (let i = 0; i < 6; i++) row = await svc.advance(created.id, { budgetMs: 0, batchRows: 25 });
    expect(row.status).toBe('RUNNING');
    expect(row.slices).toBe(8);
    expect(row.tablesDone).toBeGreaterThan(0);
    // the job picks it up and finishes it
    const tick = await svc.tick();
    expect(tick).toContain(`${row.fileName}: completed`);
    row = await svc.runToCompletion(created.id);
    expect(row.status).toBe('COMPLETED');
    expect(row.slices).toBe(9);
    expect(row.checksum).toBe(await sha256File(join(svc.dir, row.fileName)));

    const summary = await inspectDump(join(svc.dir, row.fileName));
    expect(summary.rows).toBe(row.rowsTotal);
    await restoreDump(scratch, join(svc.dir, row.fileName), { skipTables: RESTORE_SKIP_TABLES });
    for (const table of STABLE) expect(await rowsOf(scratch, table)).toEqual(await rowsOf(sourcePool, table));
  }, 120_000);

  it('runs once a day after the configured hour and prunes old backups', async () => {
    await setSecurity(t, { backupEnabled: true, backupHour: 0, backupRetentionDays: 14 });
    expect(await svc.tick()).toMatch(/^started goturtle-.*-scheduled\.sql\.gz: completed$/);
    const scheduled = await t.db.select().from(backups).where(eq(backups.kind, 'SCHEDULED'));
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(await svc.tick()).toBe('idle');
    expect(await t.db.select().from(backups).where(eq(backups.kind, 'SCHEDULED'))).toHaveLength(1);

    // retention: a 30-day-old backup and its file go, recent ones stay
    await writeFile(join(svc.dir, 'goturtle-20200101-000000-scheduled.sql.gz'), 'old');
    await t.db.insert(backups).values({ fileName: 'goturtle-20200101-000000-scheduled.sql.gz', kind: 'SCHEDULED', status: 'COMPLETED', startedAt: new Date(Date.now() - 30 * 86_400_000), sizeBytes: 3 });
    const before = (await t.db.select().from(backups)).length;
    expect(await svc.tick()).toBe('idle, removed 1 old backup(s)');
    expect((await t.db.select().from(backups)).length).toBe(before - 1);
    await expect(stat(join(svc.dir, 'goturtle-20200101-000000-scheduled.sql.gz'))).rejects.toThrow();

    await setSecurity(t, { backupEnabled: false });
    await t.db.delete(backups).where(eq(backups.kind, 'SCHEDULED'));
    expect(await svc.tick()).toBe('idle');
    expect(await t.db.select().from(backups).where(eq(backups.kind, 'SCHEDULED'))).toHaveLength(0);
  });

  it('downloads for super admins only', async () => {
    const admin = await t.as('admin');
    const res = await admin.get(`${API}/backups/${backupId}/download`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/gzip');
    expect(res.headers['content-disposition']).toContain('.sql.gz');
    expect((res.body as Buffer).length).toBe((await stat(file)).size);
    expect((await (await t.as('ops')).get(`${API}/backups/${backupId}/download`)).status).toBe(403);
    expect((await admin.get(`${API}/backups/nope/download`)).status).toBe(404);
  });

  it('restores through the API only for a super admin who types the phrase, and only when the checksum matches', async () => {
    const admin = await t.as('admin');
    const [bloom] = await t.db.select().from(brands).where(eq(brands.code, 'BLOOM'));

    // take a fresh backup, then change data
    const fresh = await admin.post(`${API}/backups`);
    expect(fresh.body.status).toBe('COMPLETED');
    const id = fresh.body.id as string;
    const phrase = fresh.body.confirmationPhrase as string;
    await t.db.update(brands).set({ name: 'Renamed After Backup' }).where(eq(brands.id, bloom.id));
    const created = await (await t.as('brandGadgets')).post(`${API}/api-keys`).send({ name: 'Made after the backup', scopes: ['*'] });
    expect(created.status).toBe(201);

    // who and how
    expect((await (await t.as('ops')).post(`${API}/backups/${id}/restore`).send({ confirmation: phrase })).status).toBe(403);
    expect((await (await t.as('brandNile')).post(`${API}/backups/${id}/restore`).send({ confirmation: phrase })).status).toBe(403);
    expect((await admin.post(`${API}/backups/${id}/restore`).send({})).status).toBe(400);
    const wrong = await admin.post(`${API}/backups/${id}/restore`).send({ confirmation: 'restore please' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.code).toBe('CONFIRMATION_MISMATCH');
    expect((await admin.post(`${API}/backups/nope/restore`).send({ confirmation: phrase })).status).toBe(404);

    // a tampered file is refused
    const path = join(svc.dir, fresh.body.fileName);
    await copyFile(path, `${path}.orig`);
    await appendFile(path, gzipSync(Buffer.from("INSERT INTO `users` (`id`) VALUES ('evil');\n")));
    const tampered = await admin.post(`${API}/backups/${id}/restore`).send({ confirmation: phrase });
    expect(tampered.status).toBe(409);
    expect(tampered.body.code).toBe('CHECKSUM_MISMATCH');
    expect((await t.db.select().from(brands).where(eq(brands.id, bloom.id)))[0].name).toBe('Renamed After Backup');
    await copyFile(`${path}.orig`, path);
    await rm(`${path}.orig`);

    // the real thing
    const res = await admin.post(`${API}/backups/${id}/restore`).send({ confirmation: phrase });
    expect(res.status).toBe(202);
    expect(res.body.restore).toMatchObject({ backupId: id, status: 'PREPARING', requestedByName: 'GoTurtle Admin' });
    let restore: any;
    for (let i = 0; i < 200; i++) {
      await new Promise((r) => setTimeout(r, 150));
      [restore] = await t.db.select().from(backupRestores).where(eq(backupRestores.id, res.body.restore.id));
      if (restore.status === 'COMPLETED' || restore.status === 'FAILED') break;
    }
    expect(restore.error).toBeNull();
    expect(restore.status).toBe('COMPLETED');
    expect(restore.rowsRestored).toBeGreaterThan(100);

    // data is back to the backup; the change and the new row are gone
    expect((await t.db.select().from(brands).where(eq(brands.id, bloom.id)))[0].name).toBe(bloom.name);
    const keys = await (await t.as('brandGadgets')).get(`${API}/api-keys?includeRevoked=true`);
    expect(keys.status).toBe(200);
    expect(keys.body.data.some((k: any) => k.name === 'Made after the backup')).toBe(false);

    // a safety backup of the pre-restore state exists and holds the change
    const [safety] = await t.db.select().from(backups).where(eq(backups.id, restore.safetyBackupId));
    expect(safety).toMatchObject({ kind: 'PRE_RESTORE', status: 'COMPLETED' });
    let found = false;
    for await (const line of readDumpLines(join(svc.dir, safety.fileName))) if (line.includes('Renamed After Backup')) found = true;
    expect(found).toBe(true);

    // the catalogue, the migrations and the audit trail of the restore survive
    expect((await t.db.select().from(backups).where(eq(backups.id, id)))).toHaveLength(1);
    const [audit] = await t.db.select().from(auditLogs).where(eq(auditLogs.action, 'backup.restore')).orderBy(desc(auditLogs.createdAt)).limit(1);
    expect(audit.after).toMatchObject({ requestedBy: 'GoTurtle Admin', safetyBackupId: safety.id });
    const latest = await admin.get(`${API}/backups/restores/latest`);
    expect(latest.body.restore).toMatchObject({ id: restore.id, status: 'COMPLETED' });
    expect((await admin.get(`${API}/auth/me`)).status).toBe(200);
  }, 120_000);

  it('adopts files found on disk and refuses to restore one without a checksum', async () => {
    const admin = await t.as('admin');
    const old = new Date(Date.now() - 3_600_000);
    const withSum = join(svc.dir, 'goturtle-20250101-010101-manual.sql.gz');
    const without = join(svc.dir, 'goturtle-20250102-010101-manual.sql.gz');
    await copyFile(file, withSum);
    await writeFile(`${withSum}.sha256`, `${await sha256File(withSum)}  x\n`);
    await copyFile(file, without);
    await utimes(withSum, old, old);
    await utimes(without, old, old);

    const list = await admin.get(`${API}/backups`);
    const a = list.body.data.find((b: any) => b.fileName === 'goturtle-20250101-010101-manual.sql.gz');
    const b = list.body.data.find((x: any) => x.fileName === 'goturtle-20250102-010101-manual.sql.gz');
    expect(a).toMatchObject({ kind: 'FOUND', status: 'COMPLETED', restorable: true });
    expect(b).toMatchObject({ kind: 'FOUND', restorable: false, checksum: null });
    const refused = await admin.post(`${API}/backups/${b.id}/restore`).send({ confirmation: b.confirmationPhrase });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('BACKUP_UNVERIFIED');

    // delete removes the row and the file
    expect((await (await t.as('ops')).delete(`${API}/backups/${b.id}`)).status).toBe(403);
    expect((await admin.delete(`${API}/backups/${b.id}`)).status).toBe(200);
    await expect(stat(without)).rejects.toThrow();
    expect((await admin.delete(`${API}/backups/${a.id}`)).status).toBe(200);
    expect((await admin.delete(`${API}/backups/${a.id}`)).status).toBe(404);
  });
});
