import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip, gzipSync } from 'node:zlib';
import { escape, escapeId } from 'mysql2';
import type { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';

/**
 * Logical database dump and restore in pure Node, through the app's own mysql2
 * pool (Hostinger shared hosting has no reliable `mysqldump`).
 *
 * File format: gzip (one member per flush, so a dump can be appended to across
 * job ticks) of plain SQL with exactly ONE statement per line:
 *
 *   -- GoTurtle backup v1
 *   -- meta {"createdAt":"…","database":"…","appVersion":"…","schemaVersion":"…"}
 *   SET NAMES utf8mb4;
 *   SET FOREIGN_KEY_CHECKS=0;
 *   -- table users {"columns":["id","name",…]}
 *   DROP TABLE IF EXISTS `users`;
 *   CREATE TABLE `users` (…);
 *   INSERT INTO `users` (`id`,`name`,…) VALUES (…),(…);
 *   …
 *   -- end {"tables":63,"rows":18234}
 *   SET FOREIGN_KEY_CHECKS=1;
 *
 * So the same file can be (a) imported as-is with phpMyAdmin / the mysql
 * client when the app cannot start (it recreates every table), and (b)
 * restored by `restoreDump` below, which only replays the INSERT lines inside
 * ONE transaction (DELETE + INSERT, all or nothing) and leaves the schema alone.
 */
export const DUMP_MAGIC = '-- GoTurtle backup v1';

export interface DumpCursor {
  /** Index into the table list. */
  table: number;
  /** Primary-key values of the last row written (keyset pagination), or null at the start of a table. */
  after: string[] | null;
  /** Rows already written for the current table (used as OFFSET for tables without a primary key). */
  offset: number;
}

export interface DumpMeta {
  createdAt: string;
  database: string;
  appVersion: string;
  schemaVersion: string;
}

export interface SliceOptions {
  /** Stop after this long and return a cursor to continue from. */
  budgetMs: number;
  batchRows?: number;
}

export interface SliceResult {
  /** null = the dump is complete. */
  cursor: DumpCursor | null;
  rows: number;
  tablesDone: number;
}

const BINARY_TYPES = new Set(['binary', 'varbinary', 'tinyblob', 'blob', 'mediumblob', 'longblob', 'bit', 'geometry', 'point', 'linestring', 'polygon']);
const MAX_STATEMENT_BYTES = 256 * 1024;
const FLUSH_BYTES = 1024 * 1024;

export async function listTables(pool: Pool): Promise<string[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME",
  );
  return rows.map((r) => String(r.name));
}

interface ColumnInfo {
  name: string;
  binary: boolean;
  primary: boolean;
}

async function tableColumns(conn: Pool | PoolConnection, table: string): Promise<ColumnInfo[]> {
  const [rows] = await conn.query<RowDataPacket[]>(
    'SELECT COLUMN_NAME AS name, DATA_TYPE AS type, COLUMN_KEY AS ckey, EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
    [table],
  );
  return rows
    .filter((r) => !/GENERATED/i.test(String(r.extra ?? '')))
    .map((r) => ({ name: String(r.name), binary: BINARY_TYPES.has(String(r.type).toLowerCase()), primary: r.ckey === 'PRI' }));
}

async function primaryKey(conn: Pool | PoolConnection, table: string): Promise<string[]> {
  const [rows] = await conn.query<RowDataPacket[]>(
    "SELECT COLUMN_NAME AS name FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION",
    [table],
  );
  return rows.map((r) => String(r.name));
}

function literal(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (Buffer.isBuffer(value)) return value.length ? `X'${value.toString('hex')}'` : "''";
  return escape(String(value));
}

/**
 * Writes the next part of a dump to `file` (appending) and returns where to
 * continue. Everything inside one slice is read from a single consistent
 * snapshot; a dump that needs several slices is consistent per slice.
 */
export async function dumpSlice(pool: Pool, file: string, tables: string[], cursor: DumpCursor | null, meta: DumpMeta, opts: SliceOptions): Promise<SliceResult> {
  const started = Date.now();
  const batchRows = opts.batchRows ?? 500;
  const pos: DumpCursor = cursor ? { ...cursor } : { table: 0, after: null, offset: 0 };
  let pending: string[] = [];
  let pendingBytes = 0;
  let rows = 0;

  const flush = async () => {
    if (!pending.length) return;
    const text = pending.join('\n') + '\n';
    pending = [];
    pendingBytes = 0;
    await appendFile(file, gzipSync(Buffer.from(text, 'utf8'), { level: 6 }), { mode: 0o600 });
  };
  const write = async (line: string) => {
    pending.push(line);
    pendingBytes += line.length;
    if (pendingBytes >= FLUSH_BYTES) await flush();
  };

  const conn = await pool.getConnection();
  try {
    await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT');

    if (!cursor) {
      await write(DUMP_MAGIC);
      await write(`-- meta ${JSON.stringify(meta)}`);
      await write('SET NAMES utf8mb4;');
      await write('SET FOREIGN_KEY_CHECKS=0;');
    }

    while (pos.table < tables.length) {
      const table = tables[pos.table];
      const columns = await tableColumns(conn, table);
      const pk = await primaryKey(conn, table);
      const binary = new Set(columns.filter((c) => c.binary).map((c) => c.name));
      const columnList = columns.map((c) => escapeId(c.name)).join(',');

      if (pos.after === null && pos.offset === 0) {
        const [[create]] = await conn.query<RowDataPacket[]>(`SHOW CREATE TABLE ${escapeId(table)}`);
        const ddl = String(create['Create Table']).replace(/\s*\r?\n\s*/g, ' ');
        await write(`-- table ${table} ${JSON.stringify({ columns: columns.map((c) => c.name) })}`);
        await write(`DROP TABLE IF EXISTS ${escapeId(table)};`);
        await write(`${ddl};`);
      }

      for (;;) {
        let sql = `SELECT ${columnList} FROM ${escapeId(table)}`;
        const params: unknown[] = [];
        if (pk.length) {
          if (pos.after) {
            sql += pk.length === 1 ? ` WHERE ${escapeId(pk[0])} > ?` : ` WHERE (${pk.map((c) => escapeId(c)).join(',')}) > (${pk.map(() => '?').join(',')})`;
            params.push(...pos.after);
          }
          sql += ` ORDER BY ${pk.map((c) => escapeId(c)).join(',')} LIMIT ${batchRows}`;
        } else {
          sql += ` LIMIT ${batchRows} OFFSET ${pos.offset}`;
        }
        const [batch] = (await conn.query({
          sql,
          values: params,
          rowsAsArray: true,
          // Every value as the exact text the server sent (no JS date / number round-trips); binary columns as bytes.
          typeCast: (field: { name: string; string: () => string | null; buffer: () => Buffer | null }) => (binary.has(field.name) ? field.buffer() : field.string()),
        } as never)) as unknown as [unknown[][]];

        if (batch.length) {
          const head = `INSERT INTO ${escapeId(table)} (${columnList}) VALUES `;
          let tuples: string[] = [];
          let bytes = 0;
          for (const row of batch) {
            const tuple = `(${row.map(literal).join(',')})`;
            if (tuples.length && bytes + tuple.length > MAX_STATEMENT_BYTES) {
              await write(`${head}${tuples.join(',')};`);
              tuples = [];
              bytes = 0;
            }
            tuples.push(tuple);
            bytes += tuple.length;
          }
          if (tuples.length) await write(`${head}${tuples.join(',')};`);
          rows += batch.length;
          pos.offset += batch.length;
          if (pk.length) {
            const last = batch[batch.length - 1];
            pos.after = pk.map((c) => String(last[columns.findIndex((col) => col.name === c)]));
          }
        }
        if (batch.length < batchRows) break; // table finished
        if (Date.now() - started >= opts.budgetMs) {
          await flush();
          await conn.query('COMMIT');
          return { cursor: { ...pos }, rows, tablesDone: pos.table };
        }
      }

      pos.table += 1;
      pos.after = null;
      pos.offset = 0;
      if (pos.table < tables.length && Date.now() - started >= opts.budgetMs) {
        await flush();
        await conn.query('COMMIT');
        return { cursor: { ...pos }, rows, tablesDone: pos.table };
      }
    }

    await flush();
    await conn.query('COMMIT');
    return { cursor: null, rows, tablesDone: tables.length };
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    conn.release();
  }
}

/** Closes a finished dump (footer with totals). */
export async function finishDump(file: string, totals: { tables: number; rows: number }): Promise<void> {
  const text = `-- end ${JSON.stringify(totals)}\nSET FOREIGN_KEY_CHECKS=1;\n`;
  await appendFile(file, gzipSync(Buffer.from(text, 'utf8')), { mode: 0o600 });
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolvePromise(hash.digest('hex')));
  });
}

/** Decompressed lines of a dump (handles multi-member gzip and honours back-pressure). */
export async function* readDumpLines(file: string): AsyncGenerator<string> {
  const source = createReadStream(file);
  const gunzip = createGunzip();
  source.on('error', (err) => gunzip.destroy(err));
  source.pipe(gunzip);
  const decoder = new StringDecoder('utf8');
  let rest = '';
  try {
    for await (const chunk of gunzip) {
      const parts = (rest + decoder.write(chunk as Buffer)).split('\n');
      rest = parts.pop() ?? '';
      yield* parts;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    source.destroy();
    gunzip.destroy();
  }
}

export class RestoreError extends Error {
  constructor(
    public readonly code: 'NOT_A_BACKUP' | 'INCOMPLETE_BACKUP' | 'SCHEMA_MISMATCH' | 'UNEXPECTED_STATEMENT',
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface DumpSummary {
  meta: DumpMeta;
  tables: Array<{ name: string; columns: string[] }>;
  rows: number;
}

const TABLE_MARKER = /^-- table (\S+) (\{.*\})$/;
const INSERT_HEAD = /^INSERT INTO `([^`]+)` \(/;

/** Reads a dump end to end without touching the database: header, table list and the closing marker must be there. */
export async function inspectDump(file: string): Promise<DumpSummary> {
  let lineNo = 0;
  let meta: DumpMeta | null = null;
  let end: { tables: number; rows: number } | null = null;
  let current: string | null = null;
  const tables: Array<{ name: string; columns: string[] }> = [];
  try {
    for await (const line of readDumpLines(file)) {
      lineNo++;
      if (lineNo === 1) {
        if (line !== DUMP_MAGIC) throw new RestoreError('NOT_A_BACKUP', 'This file is not a GoTurtle backup');
        continue;
      }
      if (line.startsWith('-- meta ')) meta = JSON.parse(line.slice(8)) as DumpMeta;
      else if (line.startsWith('-- end ')) end = JSON.parse(line.slice(7)) as { tables: number; rows: number };
      else if (line.startsWith('-- table ')) {
        const m = TABLE_MARKER.exec(line);
        if (!m) throw new RestoreError('NOT_A_BACKUP', `Unreadable table marker on line ${lineNo}`);
        current = m[1];
        tables.push({ name: current, columns: (JSON.parse(m[2]) as { columns: string[] }).columns });
      } else if (line.startsWith('INSERT INTO ')) {
        const m = INSERT_HEAD.exec(line);
        if (!m || m[1] !== current || !line.endsWith(';')) throw new RestoreError('UNEXPECTED_STATEMENT', `Unexpected INSERT on line ${lineNo}`);
      }
    }
  } catch (err) {
    if (err instanceof RestoreError) throw err;
    throw new RestoreError('NOT_A_BACKUP', `The backup file cannot be read: ${err instanceof Error ? err.message : err}`);
  }
  if (!meta) throw new RestoreError('NOT_A_BACKUP', 'This file is not a GoTurtle backup');
  if (!end || end.tables !== tables.length) throw new RestoreError('INCOMPLETE_BACKUP', 'The backup file is incomplete (it ends before the closing marker)');
  return { meta, tables, rows: end.rows };
}

export interface RestoreOptions {
  /** Tables that are neither emptied nor loaded (migration bookkeeping, the backup catalogue itself …). */
  skipTables?: string[];
  onProgress?: (p: { tables: number; rows: number }) => void | Promise<void>;
}

/** Compares a dump with the target database: every dumped table must exist and still have the dumped columns. */
export async function checkRestorable(pool: Pool, summary: DumpSummary, skip: Set<string>) {
  const existing = new Set(await listTables(pool));
  const problems: string[] = [];
  for (const t of summary.tables) {
    if (skip.has(t.name)) continue;
    if (!existing.has(t.name)) {
      problems.push(`table ${t.name} does not exist in this database`);
      continue;
    }
    const cols = new Set((await tableColumns(pool, t.name)).map((c) => c.name));
    const missing = t.columns.filter((c) => !cols.has(c));
    if (missing.length) problems.push(`table ${t.name} no longer has column(s) ${missing.join(', ')}`);
  }
  if (problems.length) {
    throw new RestoreError('SCHEMA_MISMATCH', 'This backup was taken on a different version of the app and cannot be loaded into the current database', { problems: problems.slice(0, 20) });
  }
  return existing;
}

/**
 * Loads a dump into the database `pool` points at: inside ONE transaction every
 * table is emptied and re-filled from the file, so a failure half-way rolls
 * back and leaves the database exactly as it was. The schema is not changed —
 * the dump must fit the current tables (checked first).
 */
export async function restoreDump(pool: Pool, file: string, opts: RestoreOptions = {}): Promise<{ tables: number; rows: number }> {
  const skip = new Set(opts.skipTables ?? []);
  const summary = await inspectDump(file);
  const existing = await checkRestorable(pool, summary, skip);
  const dumped = new Set(summary.tables.map((t) => t.name));

  const conn = await pool.getConnection();
  let tables = 0;
  let rows = 0;
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS=0');
    await conn.query('START TRANSACTION');
    // Tables that exist now but were not in the dump (added later) are emptied too: the result is the state at backup time.
    for (const table of existing) {
      if (!skip.has(table)) await conn.query(`DELETE FROM ${escapeId(table)}`);
    }
    let current: string | null = null;
    for await (const line of readDumpLines(file)) {
      if (line.startsWith('-- table ')) {
        current = TABLE_MARKER.exec(line)?.[1] ?? null;
        if (current && !skip.has(current)) {
          tables++;
          await opts.onProgress?.({ tables, rows });
        }
        continue;
      }
      if (!line.startsWith('INSERT INTO ')) continue;
      const target = INSERT_HEAD.exec(line)?.[1];
      if (!target || target !== current || !dumped.has(target)) throw new RestoreError('UNEXPECTED_STATEMENT', 'Unexpected statement in the backup file');
      if (skip.has(target)) continue;
      const [res] = (await conn.query(line.slice(0, -1))) as unknown as [{ affectedRows: number }];
      rows += res.affectedRows;
    }
    await conn.query('COMMIT');
    await opts.onProgress?.({ tables, rows });
    return { tables, rows };
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await conn.query('SET FOREIGN_KEY_CHECKS=1').catch(() => undefined);
    conn.release();
  }
}
