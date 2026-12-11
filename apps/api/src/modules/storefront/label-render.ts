/**
 * Server-rendered shipping label (4×6 in / 100×150 mm): a self-contained HTML
 * page with the barcode as inline SVG, so an integration can print it without
 * the portal. No scripts except the optional same-origin print button.
 */

/** Code 128 symbol widths (bar, space, bar, space, bar, space) for values 0–105; 106 is the stop symbol. */
const CODE128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132',
  '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212',
  '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311',
  '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321',
  '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212',
  '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113',
  '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
] as const;
const START_B = 104;
const STOP = 106;

/** Code 128 (subset B) symbol values for printable ASCII, including the mod-103 check symbol and stop. */
export function code128Values(text: string): number[] {
  const values = [START_B];
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code < 32 || code > 126) throw new Error(`Code 128 B cannot encode character ${JSON.stringify(ch)}`);
    values.push(code - 32);
  }
  const check = values.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
  return [...values, check, STOP];
}

/** Bars as a string of module flags ("1" = bar, "0" = space), without quiet zones. */
export function code128Modules(text: string): string {
  let out = '';
  for (const v of code128Values(text)) {
    const widths = CODE128[v];
    for (let i = 0; i < widths.length; i++) out += (i % 2 === 0 ? '1' : '0').repeat(Number(widths[i]));
  }
  return out;
}

export function code128Svg(text: string, opts: { height?: number; module?: number } = {}): string {
  const modules = code128Modules(text);
  const m = opts.module ?? 2;
  const h = opts.height ?? 70;
  const quiet = 10 * m;
  let rects = '';
  for (let i = 0; i < modules.length; ) {
    if (modules[i] !== '1') {
      i++;
      continue;
    }
    let j = i;
    while (modules[j] === '1') j++;
    rects += `<rect x="${quiet + i * m}" y="0" width="${(j - i) * m}" height="${h}"/>`;
    i = j;
  }
  const width = modules.length * m + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img" aria-label="${esc(text)}" fill="#000">${rects}</svg>`;
}

export interface LabelData {
  trackingNumber: string;
  brandReference: string | null;
  brand: { name: string; phone: string | null };
  pickupLocation: string | null;
  recipient: { name: string; phone: string; altPhone: string | null };
  address: { full: string; landmark: string | null };
  zone: { code: string; nameEn: string; nameAr: string };
  hubCode: string | null;
  type: string;
  serviceLevel: string;
  paymentMethod: string;
  codToCollectEgp: number | string;
  pieces: number;
  weightGrams: number;
  description: string | null;
  notes: string | null;
  allowOpening: boolean;
  fragile: boolean;
  createdAt: Date | string;
}

const esc = (s: unknown) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const STYLE = `
@page { size: 100mm 150mm; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #f3f4f6; font-family: "Segoe UI", Tahoma, "Noto Sans Arabic", Arial, sans-serif; color: #000; }
.toolbar { display: flex; gap: 12px; align-items: center; justify-content: center; padding: 12px; font-size: 14px; }
.toolbar button { font: inherit; padding: 8px 18px; border-radius: 8px; border: 1px solid #111; background: #111; color: #fff; cursor: pointer; }
.label { width: 100mm; height: 150mm; margin: 0 auto 12px; background: #fff; border: 1px solid #000; padding: 3mm; display: flex; flex-direction: column; gap: 1.5mm; page-break-after: always; overflow: hidden; }
.row { display: flex; justify-content: space-between; align-items: flex-start; gap: 2mm; }
.box { border: 1px solid #000; border-radius: 1.5mm; padding: 1.5mm 2mm; }
.head { font-weight: 800; font-size: 13pt; letter-spacing: .5px; }
.muted { font-size: 7pt; text-transform: uppercase; letter-spacing: .4px; color: #333; }
.big { font-size: 20pt; font-weight: 800; line-height: 1; }
.tn { font-family: "Consolas", "Courier New", monospace; font-size: 13pt; font-weight: 700; text-align: center; letter-spacing: 1.5px; }
.addr { font-size: 10.5pt; line-height: 1.35; }
.name { font-size: 12.5pt; font-weight: 700; }
.cod { text-align: center; }
.cod .amount { font-size: 18pt; font-weight: 800; }
.tags { display: flex; flex-wrap: wrap; gap: 1.5mm; font-size: 7.5pt; font-weight: 700; }
.tags span { border: 1px solid #000; border-radius: 1mm; padding: .5mm 1.5mm; }
.grow { flex: 1; min-height: 0; }
.small { font-size: 8pt; }
[dir="auto"] { unicode-bidi: plaintext; }
@media print { html, body { background: #fff; } .toolbar { display: none; } .label { margin: 0; border: 0; } }
`;

/** One or more labels as a printable HTML document. */
export function renderLabelsHtml(labels: LabelData[], opts: { printScriptUrl?: string } = {}): string {
  const pages = labels
    .map((l) => {
      const cod = l.paymentMethod === 'COD' ? `${esc(l.codToCollectEgp)} EGP` : 'PREPAID · مدفوع';
      const tags = [
        esc(l.serviceLevel.replace(/_/g, ' ')),
        l.type !== 'DELIVERY' ? esc(l.type.replace(/_/g, ' ')) : '',
        l.fragile ? 'FRAGILE · قابل للكسر' : '',
        l.allowOpening ? 'MAY OPEN · يسمح بالفتح' : 'DO NOT OPEN · ممنوع الفتح',
      ].filter(Boolean);
      return `<section class="label">
  <div class="row">
    <div><div class="head">GoTurtle</div><div class="small" dir="auto">${esc(l.brand.name)}${l.brandReference ? ` · #${esc(l.brandReference)}` : ''}</div></div>
    <div class="box" style="text-align:center"><div class="muted">Zone · المنطقة</div><div class="big">${esc(l.zone.code)}</div>${l.hubCode ? `<div class="small">Hub ${esc(l.hubCode)}</div>` : ''}</div>
  </div>
  <div>${code128Svg(l.trackingNumber)}<div class="tn">${esc(l.trackingNumber)}</div></div>
  <div class="box grow">
    <div class="muted">Deliver to · المرسل إليه</div>
    <div class="name" dir="auto">${esc(l.recipient.name)}</div>
    <div class="small" dir="ltr">${esc(l.recipient.phone)}${l.recipient.altPhone ? ` · ${esc(l.recipient.altPhone)}` : ''}</div>
    <div class="addr" dir="auto">${esc(l.address.full)}</div>
    ${l.address.landmark ? `<div class="small" dir="auto">${esc(l.address.landmark)}</div>` : ''}
    <div class="small" dir="auto">${esc(l.zone.nameAr)} · ${esc(l.zone.nameEn)}</div>
  </div>
  <div class="row">
    <div class="box cod" style="flex:1"><div class="muted">Collect · المطلوب تحصيله</div><div class="amount">${cod}</div></div>
    <div class="box" style="flex:1"><div class="muted">Parcel · الشحنة</div><div class="small">${esc(l.pieces)} pcs · ${esc((l.weightGrams / 1000).toFixed(2))} kg</div><div class="small" dir="auto">${esc((l.description ?? '').slice(0, 60))}</div></div>
  </div>
  ${l.notes ? `<div class="small" dir="auto"><b>Notes · ملاحظات:</b> ${esc(l.notes.slice(0, 160))}</div>` : ''}
  <div class="row"><div class="tags">${tags.map((t) => `<span>${t}</span>`).join('')}</div><div class="small">${esc(new Date(l.createdAt).toISOString().slice(0, 10))}</div></div>
</section>`;
    })
    .join('\n');
  const title = labels.length === 1 ? `GoTurtle label ${esc(labels[0].trackingNumber)}` : `GoTurtle labels (${labels.length})`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="toolbar"><button type="button" id="gt-print">Print · طباعة</button><span>100 × 150 mm (4 × 6 in)</span></div>
${pages}
${opts.printScriptUrl ? `<script src="${esc(opts.printScriptUrl)}" defer></script>` : ''}
</body>
</html>`;
}
