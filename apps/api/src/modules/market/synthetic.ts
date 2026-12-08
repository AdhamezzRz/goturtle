import { mulberry32 } from './analysis';
import { dayOf, type ParsedOrder, type PaymentKey, type PositionKey } from './columns';

/**
 * A synthetic order book with a realistic shape (for the demo and tests; no real
 * customers): Greater Cairo heavy with East New Cairo the largest area, campaign
 * spikes (start/middle of the month, 11.11, Black Friday), cash on delivery for
 * most orders and a stuck backlog of overdue parcels. Deterministic per seed.
 */

const AREAS: Array<[gov: string, area: string, weight: number, leadDays: number, success: number]> = [
  ['القاهرة', 'التجمع الخامس', 11.5, 3.2, 0.6], ['القاهرة', 'مدينتي', 2.4, 4.5, 0.42], ['القاهرة', 'الرحاب', 1.0, 3.0, 0.6],
  ['القاهرة', 'الشروق', 2.6, 4.5, 0.44], ['القاهرة', 'بدر', 0.7, 5.0, 0.45], ['القليوبية', 'العبور', 3.0, 4.2, 0.38],
  ['الجيزة', 'السادس من أكتوبر', 8.2, 7.0, 0.52], ['الجيزة', 'الشيخ زايد', 3.1, 6.5, 0.56], ['الجيزة', 'حدائق أكتوبر', 0.4, 7.5, 0.5],
  ['القاهرة', 'مدينة نصر', 6.0, 3.8, 0.6], ['القاهرة', 'مصر الجديدة', 4.5, 3.9, 0.58], ['القاهرة', 'عين شمس', 2.2, 4.5, 0.52],
  ['القاهرة', 'المعادي', 4.1, 3.8, 0.58], ['القاهرة', 'المقطم', 1.3, 4.0, 0.55], ['القاهرة', 'حلوان', 1.2, 4.5, 0.5],
  ['الجيزة', 'الهرم', 4.5, 7.2, 0.5], ['الجيزة', 'الدقي', 1.9, 6.0, 0.55], ['الجيزة', 'إمبابة', 0.6, 7.0, 0.49],
  ['القاهرة', 'وسط البلد', 1.7, 4.8, 0.5], ['القاهرة', 'شبرا', 0.9, 5.0, 0.5], ['القليوبية', 'شبرا الخيمة', 0.9, 8.0, 0.4],
  ['القاهرة', 'غير محددة', 8.0, 5.5, 0.5], ['الجيزة', 'غير محددة', 1.6, 6.0, 0.5],
  ['الإسكندرية', 'غير محددة', 7.0, 6.5, 0.62], ['الدقهلية', 'غير محددة', 4.7, 8.0, 0.52], ['الشرقية', 'غير محددة', 2.8, 8.0, 0.5],
  ['الغربية', 'غير محددة', 2.5, 8.0, 0.5], ['دمياط', 'غير محددة', 1.7, 8.5, 0.5], ['السويس', 'غير محددة', 1.3, 7.5, 0.5],
  ['الإسماعيلية', 'غير محددة', 1.2, 7.5, 0.5], ['بورسعيد', 'غير محددة', 1.0, 7.5, 0.5], ['أسيوط', 'غير محددة', 0.8, 9.0, 0.45],
  ['المنوفية', 'غير محددة', 0.7, 8.0, 0.5], ['البحيرة', 'غير محددة', 0.5, 8.0, 0.5], ['أسوان', 'غير محددة', 0.2, 10.0, 0.4],
];
const EAST = new Set(['التجمع الخامس', 'مدينتي', 'الرحاب', 'الشروق', 'بدر', 'العبور']);
const HEROES: Record<string, string> = {
  'التجمع الخامس': 'طه (التجمع)', 'الرحاب': 'صابر (الرحاب)', 'السادس من أكتوبر': 'كريم (أكتوبر)', 'الشيخ زايد': 'كريم (أكتوبر)',
  'وسط البلد': 'وليد (وسط البلد)', 'مدينة نصر': 'عمرو (مدينة نصر)', 'الإسكندرية': 'رفعت (الإسكندرية)',
};
const COMPANY = 'شركة شحن خارجية (الشركة)';
const REASONS = ['العميل ملغي الطلب', 'العميل مش بيرد على التليفون', 'العميل طلب ميعاد تاني', 'العنوان غلط أو ناقص', 'العميل ملغي الطلب يوجد اوردر تاني'];
const PAY: Array<[PaymentKey, string, number]> = [['COD', 'عند الاستلام', 92.5], ['APPLE_PAY', 'Apple Pay', 3], ['CARD', 'بطاقة', 2.2], ['VALU', 'valU', 1.6], ['WALLET', 'محفظة', 0.7]];

const pad = (n: number) => String(n).padStart(2, '0');
const wallMinutes = (day: string, h: number, m: number) => Math.round(Date.parse(`${day}T${pad(h)}:${pad(m)}:00Z`) / 60_000);
const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

/** Campaign multiplier for a day: 1st/15th from October, 11.11 and Black Friday (last Friday of November). */
function campaignBoost(day: string): number {
  const [, m, d] = day.split('-').map(Number);
  if (m === 11 && d === 11) return 11;
  const date = new Date(`${day}T00:00:00Z`);
  if (m === 11 && date.getUTCDay() === 5 && d > 23) return 9;
  if (m >= 10 && (d === 1 || d === 15)) return 4;
  if (m >= 10 && (d === 2 || d === 16)) return 2.8;
  return 1;
}

export function syntheticOrders(seed = 7, endDay = '2026-12-08', days = 115): ParsedOrder[] {
  const rand = mulberry32(seed);
  const pick = <T>(list: Array<[T, ...unknown[]]>, weightIndex: number): number => {
    const total = list.reduce((s, x) => s + (x[weightIndex] as number), 0);
    let r = rand() * total;
    for (let i = 0; i < list.length; i++) {
      r -= list[i][weightIndex] as number;
      if (r <= 0) return i;
    }
    return list.length - 1;
  };
  const start = addDays(endDay, -(days - 1));
  const nowMin = wallMinutes(endDay, 23, 59);
  const out: ParsedOrder[] = [];
  let seq = 1000;
  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    // Growth to October, then quieter normal days (the store leans on campaigns).
    const t = i / days;
    const base = t < 0.35 ? 8 + t * 220 : t < 0.65 ? 85 : 85 - (t - 0.65) * 90;
    const n = Math.round(base * campaignBoost(day) * (0.85 + rand() * 0.3));
    for (let k = 0; k < n; k++) {
      const a = AREAS[pick(AREAS, 2)];
      const [gov, area, , leadDays, success] = a;
      const hour = rand() < 0.45 ? 19 + Math.floor(rand() * 5) : Math.floor(rand() * 24);
      const at = wallMinutes(day, hour % 24, Math.floor(rand() * 60));
      const ageDays = (nowMin - at) / 1440;
      const pay = PAY[pick(PAY, 2)];
      const prepaid = pay[0] !== 'COD';
      const total = Math.round(600 + rand() * 1700);
      const fee = gov === 'القاهرة' || gov === 'الجيزة' || gov === 'القليوبية' ? (EAST.has(area) && area !== 'التجمع الخامس' && area !== 'الرحاب' ? 80 : 75) : 100 + Math.round(rand() * 10) * 10;
      let status: ParsedOrder['status'];
      let late = false;
      let position: PositionKey | null = null;
      let deliveredAt: number | null = null;
      let cancelledAt: number | null = null;
      let lateDays: number | null = null;
      if (ageDays < 6 && rand() < 0.55) status = 'PENDING';
      else {
        const pDeliver = prepaid ? 0.8 : success * 0.78;
        const r = rand();
        if (r < pDeliver && ageDays > 1) {
          status = 'DELIVERED';
          deliveredAt = Math.min(nowMin, at + Math.round((leadDays * (0.4 + rand() * 1.3)) * 1440));
        } else if (r < pDeliver + 0.19) {
          status = 'CANCELLED';
          cancelledAt = Math.min(nowMin, at + Math.round(rand() * 6 * 1440));
        } else {
          status = 'OPEN';
          late = ageDays > 4 && rand() < 0.93;
          if (late) {
            lateDays = Math.max(1, Math.round(ageDays - 3));
            const pr = rand();
            position = pr < 0.58 ? 'RTW' : pr < 0.93 ? 'OFD' : pr < 0.97 ? 'FAILED' : 'UNASSIGNED';
          }
        }
      }
      const courier = position === 'UNASSIGNED' || !position ? null : rand() < 0.5 ? COMPANY : HEROES[area] ?? HEROES[gov] ?? 'مندوب حر';
      const attempts = late ? (rand() < 0.38 ? 0 : 1) : null;
      out.push({
        no: `#${++seq}`, at, day, hour: hour % 24, weekday: new Date(`${day}T00:00:00Z`).getUTCDay(), governorate: gov, area, status,
        channel: rand() < 0.9 ? 'الموقع' : 'تطبيق iPhone', payment: pay[0], paymentLabel: pay[1], totalCents: total * 100, feeCents: fee * 100,
        discountCents: rand() < 0.02 ? 5000 : 0, deliveredAt, cancelledAt, late, lateDays, promisedAt: null, position, courier,
        address: '', city: '', district: '', notes: '',
        attempts, lastReason: late && attempts ? REASONS[Math.floor(rand() * REASONS.length)] : null,
      });
    }
  }
  return out.sort((x, y) => x.at - y.at).map((o) => ({ ...o, day: dayOf(o.at) }));
}
