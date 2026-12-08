import { createConnection, type RowDataPacket } from 'mysql2/promise';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { MIGRATIONS_FOLDER, runMigrations } from '../src/db/migrate';

/**
 * Regression: a database that recorded a later migration before earlier-stamped ones
 * were merged (parallel branches deployed one by one) must still get the missing ones.
 * Drizzle's stock migrator skipped them, which broke sign-in in production.
 */
const sourceUrl = new URL(process.env.DATABASE_URL!);
const scratchName = `${sourceUrl.pathname.slice(1)}_migrations`;
const scratchUrl = (() => {
  const u = new URL(sourceUrl.toString());
  u.pathname = `/${scratchName}`;
  return u.toString();
})();
const conn = (database?: string) =>
  createConnection({
    host: sourceUrl.hostname,
    port: Number(sourceUrl.port || 3306),
    user: decodeURIComponent(sourceUrl.username),
    password: decodeURIComponent(sourceUrl.password),
    database,
    multipleStatements: false,
  });

describe('Database migrations (e2e)', () => {
  beforeAll(async () => {
    const admin = await conn();
    await admin.query(`DROP DATABASE IF EXISTS \`${scratchName}\``);
    await admin.query(`CREATE DATABASE \`${scratchName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.end();
  });

  afterAll(async () => {
    const admin = await conn();
    await admin.query(`DROP DATABASE IF EXISTS \`${scratchName}\``);
    await admin.end();
  });

  it('applies migrations skipped because a newer one was recorded first', async () => {
    const all = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
    const last = all.length - 1;
    // Simulate the production history: everything up to 0002, then the customer and
    // market migrations only (security, growth, money and expansion merged later).
    const recorded = (i: number) => i <= 2 || i === 5 || i === 8 || i === last;
    const db = await conn(scratchName);
    await db.query('create table __drizzle_migrations (id serial primary key, hash text not null, created_at bigint)');
    for (const [i, m] of all.entries()) {
      if (!recorded(i)) continue;
      for (const stmt of m.sql) if (stmt.trim()) await db.query(stmt);
      await db.query('insert into __drizzle_migrations (hash, created_at) values (?, ?)', [m.hash, m.folderMillis]);
    }
    const tableExists = async (name: string) => {
      const [rows] = await db.query<RowDataPacket[]>('select 1 from information_schema.tables where table_schema = ? and table_name = ?', [scratchName, name]);
      return rows.length > 0;
    };
    expect(await tableExists('login_locks')).toBe(false);

    const applied = await runMigrations(scratchUrl);
    // Everything not recorded runs, in journal order (3, 4, 6, 7 and any migration merged between market and the newest).
    const missing = all.map((_, i) => i).filter((i) => !recorded(i));
    expect(missing.slice(0, 4)).toEqual([3, 4, 6, 7]);
    expect(applied).toEqual(missing.map((i) => String(all[i].folderMillis)));
    expect(await tableExists('login_locks')).toBe(true);
    expect(await tableExists('auth_sessions')).toBe(true);
    const [rows] = await db.query<RowDataPacket[]>('select count(*) as n from __drizzle_migrations');
    expect(Number(rows[0].n)).toBe(all.length);

    // A second run is a no-op.
    expect(await runMigrations(scratchUrl)).toEqual([]);
    await db.end();
  }, 60_000);
});
