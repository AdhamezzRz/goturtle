import { deflateRawSync } from 'node:zlib';

/**
 * Test helpers for market studies: a minimal ZIP writer (deflateRawSync) that
 * builds real .xlsx files, a CSV builder and a small hand-checked order set.
 * All data here is synthetic.
 */

export const API = '/api/v1';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal ZIP writer: deflate (or stored) entries + central directory. */
export function zip(files: Record<string, string | Buffer>, opts: { store?: string[] } = {}): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const stored = opts.store?.includes(name) ?? false;
    const data = stored ? raw : deflateRawSync(raw);
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

export type XCell = string | number | boolean | null | { date: number } | { inline: string } | { rich: string[] } | { formulaStr: string };

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const colName = (i: number) => {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/**
 * Builds a real .xlsx: shared strings for plain text (rich-text runs for {rich}),
 * inline strings, formula strings, numbers, booleans and date serials styled
 * with a date number format (style 1 = built-in 22, style 2 = custom "dd/mm/yyyy").
 */
export function buildXlsx(sheets: Array<{ name: string; rows: XCell[][] }>): Buffer {
  const shared: string[] = [];
  const sharedXml: string[] = [];
  const sIndex = (text: string, xml: string) => {
    shared.push(text);
    sharedXml.push(xml);
    return shared.length - 1;
  };
  const files: Record<string, string> = {};
  sheets.forEach((sheet, si) => {
    const rows = sheet.rows.map((row, ri) => {
      const cells = row.map((v, ci) => {
        const r = `${colName(ci)}${ri + 1}`;
        if (v === null || v === undefined) return '';
        if (typeof v === 'number') return `<c r="${r}"><v>${v}</v></c>`;
        if (typeof v === 'boolean') return `<c r="${r}" t="b"><v>${v ? 1 : 0}</v></c>`;
        if (typeof v === 'string') return `<c r="${r}" t="s"><v>${sIndex(v, `<si><t xml:space="preserve">${esc(v)}</t></si>`)}</v></c>`;
        if ('date' in v) return `<c r="${r}" s="${Number.isInteger(v.date) ? 2 : 1}"><v>${v.date}</v></c>`;
        if ('inline' in v) return `<c r="${r}" t="inlineStr"><is><t>${esc(v.inline)}</t></is></c>`;
        if ('rich' in v) return `<c r="${r}" t="s"><v>${sIndex(v.rich.join(''), `<si>${v.rich.map((p, k) => `<r>${k ? '<rPr><b/></rPr>' : ''}<t xml:space="preserve">${esc(p)}</t></r>`).join('')}<rPh sb="0" eb="1"><t>ignored</t></rPh></si>`)}</v></c>`;
        return `<c r="${r}" t="str"><f>A1</f><v>${esc(v.formulaStr)}</v></c>`;
      });
      return `<row r="${ri + 1}">${cells.join('')}</row>`;
    });
    files[`xl/worksheets/sheet${si + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`;
  });
  files['[Content_Types].xml'] = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>';
  files['xl/workbook.xml'] = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`;
  files['xl/_rels/workbook.xml.rels'] = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`;
  files['xl/sharedStrings.xml'] = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${sharedXml.join('')}</sst>`;
  files['xl/styles.xml'] = '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="22"/><xf numFmtId="164"/></cellXfs></styleSheet>';
  return zip(files);
}

export function buildCsv(rows: Array<Array<string | number | null>>): Buffer {
  const cell = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return Buffer.from(`﻿${rows.map((r) => r.map(cell).join(',')).join('\n')}`, 'utf8');
}

/** Excel serial for a Cairo wall-clock date-time. */
export const serial = (iso: string) => Date.parse(`${iso}Z`) / 86_400_000 + 25569;

/** Arabic headers of the store export we were given (subset is enough). */
export const AR_HEADERS = ['رقم الطلب', 'التاريخ والوقت', 'المحافظة', 'المنطقة', 'الحالة', 'طريقة الدفع', 'التوصيل (ج.م)', 'الإجمالي (ج.م)', 'تاريخ التسليم', 'متأخر الآن؟', 'أيام التأخير', 'وضع الشحنة', 'المندوب', 'العنوان', 'المنطقة كما كُتبت', 'ملاحظات التوصيل'];

/**
 * Ten hand-checked orders (all on 2026-11-02..05):
 *  #1 Fifth Settlement (given)  delivered after 1 day, COD, 1000 EGP, fee 75
 *  #2 Rehab (address)           delivered after 3 days, card, 2000 EGP, fee 75
 *  #3 Madinaty (franco address) cancelled, COD, 500
 *  #4 Nasr City (given)         delivered after 2 days, COD, 800, fee 60
 *  #5 Nasr City (Arabic digits) open, late 10 days, out for delivery with company courier, COD, 1200
 *  #6 Alexandria                open, late 5 days, back in warehouse, COD, 900
 *  #7 Cairo, no area             pending, COD, 300
 *  #8 Heliopolis (English)       open, not late, COD, 700
 *  #9 Giza / 6th October ("٦ أكتوبر") delivered after 6 days, wallet, 1500
 * #10 Dakahlia                  cancelled, COD, 400
 */
export function handOrders(): XCell[][] {
  const r = (no: string, at: string, gov: string, area: string, status: string, pay: string, fee: number, total: number, delivered: string | null, late: string, lateDays: number | null, pos: string, courier: string, address: string, district: string, notes: string): XCell[] =>
    [no, at, gov, area, status, pay, fee, total, delivered, late, lateDays, pos, courier, address, district, notes];
  return [
    AR_HEADERS,
    r('#1', '2026-11-02 10:00', 'القاهرة', 'التجمع الخامس', 'تم التسليم', 'عند الاستلام', 75, 1000, '2026-11-03 10:00', '', null, '', '', 'عمارة 5', '', ''),
    r('#2', '2026-11-02 12:00', 'القاهرة', 'غير محددة', 'تم التسليم', 'بطاقة', 75, 2000, '2026-11-05 12:00', '', null, '', '', 'مدينة الرحاب مجموعة ٩٠', '', ''),
    r('#3', '2026-11-03 20:00', 'القاهرة', 'غير محددة', 'ملغى', 'عند الاستلام', 80, 500, null, '', null, '', '', 'Madinaty B2 group 15', '', ''),
    r('#4', '2026-11-03 21:00', 'القاهرة', 'مدينة نصر', 'تم التسليم', 'عند الاستلام', 60, 800, '2026-11-05 21:00', '', null, '', '', 'x', '', ''),
    r('#5', '2026-11-04 09:00', 'القاهرة', 'غير محددة', 'مؤكَّد — لم يُسلَّم بعد', 'عند الاستلام', 60, 1200, null, 'متأخر', 10, 'خرجت للتوصيل', 'بروزون (الشركة)', '١٢ شارع عباس العقاد', '', ''),
    r('#6', '2026-11-04 10:00', 'الإسكندرية', 'غير محددة', 'مؤكَّد — لم يُسلَّم بعد', 'عند الاستلام', 85, 900, null, 'متأخر', 5, 'عادت إلى المخزن', 'محمد (الاسكندرية)', 'سموحة', '', ''),
    r('#7', '2026-11-04 11:00', 'القاهرة', 'غير محددة', 'بانتظار التأكيد', 'عند الاستلام', 60, 300, null, '', null, '', '', 'شقة 3', '', ''),
    r('#8', '2026-11-05 08:00', 'القاهرة', 'غير محددة', 'مؤكَّد — لم يُسلَّم بعد', 'عند الاستلام', 60, 700, null, 'في الموعد', null, '', '', 'Heliopolis, Korba street', '', ''),
    r('#9', '2026-11-05 09:00', 'الجيزة', 'غير محددة', 'تم التسليم', 'محفظة', 80, 1500, '2026-11-11 09:00', '', null, '', '', 'الحي ١٢', '٦ أكتوبر', ''),
    r('#10', '2026-11-05 10:00', 'الدقهلية', 'غير محددة', 'ملغى', 'عند الاستلام', 100, 400, null, '', null, '', '', 'المنصورة', '', ''),
  ];
}
