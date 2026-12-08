/* eslint-disable no-console */
import 'dotenv/config';
import { createPool } from 'mysql2/promise';
import { normalizeDatabaseUrl } from '../../db/client';
import { inspectDump, restoreDump, sha256File } from './dump';
import { RESTORE_SKIP_TABLES } from './skip-tables';

/**
 * Restore a backup file when the portals are not reachable:
 *
 *   node apps/api/dist/modules/backups/restore-cli.js <file.sql.gz> [--yes]
 *
 * Uses DATABASE_URL. The schema must already exist (start the app once, or run
 * `npm run db:migrate`): the data is replaced inside one transaction, exactly
 * like the restore in Ops → Settings → Security. Without --yes it only checks the file.
 */
async function main() {
  const [file, flag] = process.argv.slice(2);
  const url = process.env.DATABASE_URL;
  if (!file || !url) {
    console.error('Usage: DATABASE_URL=mysql://… node restore-cli.js <backup.sql.gz> [--yes]');
    process.exit(2);
  }
  const summary = await inspectDump(file);
  console.log(`Backup of ${summary.meta.database} taken ${summary.meta.createdAt} (app ${summary.meta.appVersion}): ${summary.tables.length} tables, ${summary.rows} rows`);
  console.log(`sha256 ${await sha256File(file)}`);
  if (flag !== '--yes') {
    console.log('File is readable and complete. Run again with --yes to replace the database contents.');
    return;
  }
  const pool = createPool({ uri: normalizeDatabaseUrl(url), connectionLimit: 2, timezone: 'Z', charset: 'utf8mb4_unicode_ci' });
  try {
    const result = await restoreDump(pool, file, { skipTables: RESTORE_SKIP_TABLES });
    console.log(`✔ restored ${result.rows} rows into ${result.tables} tables`);
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('✖ restore failed — nothing was changed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
