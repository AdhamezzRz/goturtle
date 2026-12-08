import { inflateRawSync } from 'node:zlib';

/**
 * Minimal, dependency-free XLSX reader: a ZIP central-directory reader
 * (stored + deflate entries via zlib.inflateRawSync) and a small XML scanner for
 * xl/workbook.xml (+ rels), xl/sharedStrings.xml (rich-text runs included),
 * xl/styles.xml (to recognise date-formatted numbers) and the worksheets.
 *
 * Cell types handled: s (shared string), str (formula string), inlineStr, n
 * (numbers; date-formatted numbers become 'YYYY-MM-DD HH:mm' strings), b, e.
 */
export type Cell = string | number | boolean | null;
export interface Sheet {
  name: string;
  rows: Cell[][];
}

export class XlsxError extends Error {}

// ------------------------------------------------------------------ zip

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localOffset: number;
}

export function readZip(buf: Buffer): Map<string, () => Buffer> {
  // End of central directory: scan backwards (comment may follow).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new XlsxError('Not a zip archive');
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let i = 0; i < total; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxError('Corrupt zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.push({ name, method, compressedSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const out = new Map<string, () => Buffer>();
  for (const e of entries) {
    out.set(e.name.replace(/^\/+/, ''), () => {
      const lp = e.localOffset;
      if (buf.readUInt32LE(lp) !== 0x04034b50) throw new XlsxError(`Corrupt zip entry ${e.name}`);
      const start = lp + 30 + buf.readUInt16LE(lp + 26) + buf.readUInt16LE(lp + 28);
      const data = buf.subarray(start, start + e.compressedSize);
      if (e.method === 0) return Buffer.from(data);
      if (e.method === 8) return inflateRawSync(data);
      throw new XlsxError(`Unsupported zip compression ${e.method}`);
    });
  }
  return out;
}

// ------------------------------------------------------------------ xml helpers

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(s: string): string {
  if (s.indexOf('&') < 0 && s.indexOf('_x') < 0) return s;
  return s
    .replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) =>
      e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e])
    .replace(/_x([0-9a-fA-F]{4})_/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(tag))) {
    out[m[1]] = decodeXml(m[3] ?? m[4] ?? '');
  }
  return out;
}

/** Text of every <t> inside a fragment, skipping phonetic runs (<rPh>). */
function textOf(fragment: string): string {
  const clean = fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
  let out = '';
  const re = /<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean))) out += m[1] ?? '';
  return decodeXml(out);
}

// ------------------------------------------------------------------ styles / dates

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code: string): boolean {
  const stripped = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '');
  return /[dmyhs]/i.test(stripped) && !/^[#0.,%\s]*$/.test(stripped);
}

function dateStyles(xml: string | null): Set<number> {
  const dates = new Set<number>();
  if (!xml) return dates;
  const custom = new Map<number, string>();
  for (const m of xml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const a = attrs(m[1]);
    custom.set(Number(a.numFmtId), a.formatCode ?? '');
  }
  const cellXfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  let i = 0;
  for (const m of cellXfs.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)) {
    const id = Number(attrs(m[1]).numFmtId ?? 0);
    if (BUILTIN_DATE_FORMATS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)!))) dates.add(i);
    i++;
  }
  return dates;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Excel serial → 'YYYY-MM-DD' or 'YYYY-MM-DD HH:mm' (wall clock, no time zone shift). */
export function excelSerialToText(serial: number, date1904 = false): string {
  const ms = Math.round((serial - (date1904 ? -1462 : 0) - 25569) * 86_400_000);
  const d = new Date(ms);
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  if (Number.isInteger(serial)) return day;
  return `${day} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

// ------------------------------------------------------------------ workbook

function colIndex(ref: string): number {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

function resolveTarget(target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = `xl/${target}`.split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.') out.push(p);
  }
  return out.join('/');
}

export function readXlsx(buf: Buffer, opts: { maxRows?: number } = {}): Sheet[] {
  const zip = readZip(buf);
  const text = (name: string): string | null => {
    const get = zip.get(name);
    return get ? get().toString('utf8') : null;
  };
  const workbook = text('xl/workbook.xml');
  if (!workbook) throw new XlsxError('Not an Excel workbook (xl/workbook.xml missing)');
  const date1904 = /<workbookPr\b[^>]*date1904\s*=\s*"(1|true)"/.test(workbook);

  const rels = new Map<string, string>();
  for (const m of (text('xl/_rels/workbook.xml.rels') ?? '').matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const a = attrs(m[1]);
    if (a.Id && a.Target) rels.set(a.Id, resolveTarget(a.Target));
  }

  const shared: string[] = [];
  const sst = text('xl/sharedStrings.xml');
  if (sst) for (const m of sst.matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) shared.push(m[1] ? textOf(m[1]) : '');

  const dates = dateStyles(text('xl/styles.xml'));
  const maxRows = opts.maxRows ?? Infinity;

  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const a = attrs(m[1]);
    const rid = a['r:id'] ?? Object.entries(a).find(([k]) => k.endsWith(':id'))?.[1];
    const path = (rid && rels.get(rid)) ?? null;
    const xml = path ? text(path) : null;
    if (!xml) continue;
    sheets.push({ name: a.name ?? `Sheet${sheets.length + 1}`, rows: parseSheet(xml, shared, dates, date1904, maxRows) });
  }
  if (!sheets.length) throw new XlsxError('The workbook has no worksheets');
  return sheets;
}

function parseSheet(xml: string, shared: string[], dates: Set<number>, date1904: boolean, maxRows: number): Cell[][] {
  const rows: Cell[][] = [];
  const data = /<sheetData\b[^>]*>([\s\S]*)<\/sheetData>/.exec(xml)?.[1] ?? '';
  const rowRe = /<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(data))) {
    if (rows.length > maxRows) break;
    const row: Cell[] = [];
    const inner = rm[1];
    if (inner) {
      let next = 0;
      cellRe.lastIndex = 0;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(inner))) {
        const a = attrs(cm[1]);
        const col = a.r ? colIndex(a.r) : next;
        next = col + 1;
        const body = cm[2] ?? '';
        const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value: Cell = null;
        switch (a.t) {
          case 's':
            value = v === undefined ? null : shared[Number(v)] ?? null;
            break;
          case 'inlineStr':
            value = textOf(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? '');
            break;
          case 'str':
          case 'e':
            value = v === undefined ? null : decodeXml(v);
            break;
          case 'b':
            value = v === '1';
            break;
          default: {
            if (v === undefined || v === '') break;
            const n = Number(v);
            if (!Number.isFinite(n)) value = decodeXml(v);
            else if (a.s !== undefined && dates.has(Number(a.s))) value = excelSerialToText(n, date1904);
            else value = n;
          }
        }
        if (col >= 0 && col < 512) row[col] = value;
      }
    }
    for (let i = 0; i < row.length; i++) if (row[i] === undefined) row[i] = null;
    rows.push(row);
  }
  return rows;
}
