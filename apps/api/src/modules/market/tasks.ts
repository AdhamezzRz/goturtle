import { AREA_BY_KEY, CLUSTER_BY_KEY } from './areas';
import type { MarketSummary } from './market.types';

/**
 * Launch workflow generated from a study: "rescue this week" actions with their
 * counts, the weeks 1–2 / 3–6 / 7–12 launch plan and the "set up in GoTurtle"
 * steps. Each task carries an i18n template key + params so the portal can show
 * it in Arabic or English; title/detail hold the English text as a fallback.
 */

export const TASK_PHASES = ['RESCUE', 'SETUP', 'WEEKS_1_2', 'WEEKS_3_6', 'WEEKS_7_12'] as const;
export type TaskPhase = (typeof TASK_PHASES)[number];
export const TASK_STATUSES = ['TODO', 'DOING', 'DONE'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface GeneratedTask {
  phase: TaskPhase;
  templateKey: string;
  templateParams: Record<string, string | number>;
  title: string;
  detail: string;
  ownerRole: string;
  dueInDays: number;
}

const f0 = (n: number) => Math.round(n).toLocaleString('en-US');
const egp = (cents: number) => {
  const v = cents / 100;
  return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : f0(v);
};

/** English text of every template (the portal has the same keys in its dictionary, in both languages). */
const EN: Record<string, [string, string]> = {
  rescueRtw: ['Close {n} returns sitting in the warehouse', 'Mark them cancelled and put the stock back on sale. EGP {value} of goods is tied up; median {days} days overdue.'],
  rescueOfd: ['Reconcile {n} "out for delivery" parcels', 'Go parcel by parcel with each courier: delivered and unpaid, still in hand, or lost. EGP {value}; median {days} days out.'],
  rescueFailed: ['Bring back {n} failed parcels to the hub', 'Call each customer once, then return or reschedule. EGP {value}.'],
  rescueUnassigned: ['Assign or cancel {n} orders with no courier', 'Median {days} days without a courier. EGP {value}.'],
  rescuePending: ['Confirm or cancel {n} orders waiting for confirmation', '{over3} are older than three days. EGP {value} waiting.'],
  rescueDuplicates: ['Merge duplicate orders at confirmation', '{n} orders were cancelled as duplicates ("there is another order"). Catch them before they reach a courier.'],
  rescueCompany: ['Get a signed reconciliation from {courier}', 'They hold {n} overdue orders, {ofd} of them "out for delivery" worth EGP {value}.'],
  rescueRule: ['Set the 48-hour rule', 'No order stays "out for delivery" past 48 hours without a result.'],
  hub: ['Open a micro-hub in {area}', 'The nearest hub, {hub}, is {km} km away. Hub code {code}.'],
  hire: ['Hire {fullTime} full-time heroes and sign up {freelancers} freelancers', 'About {normalDay} orders a normal day and up to {max} on a campaign day, at {drops} drops per hero.'],
  confirmCod: ['Confirm every cash order by WhatsApp before it leaves', 'Cancel after two unanswered tries.'],
  promise: ['Promise next day in {core}', 'Two days in {satellites}.'],
  campaignCalendar: ['Get the campaign calendar a week ahead', 'On campaign days promise two days and spread the load with time slots.'],
  areaDropdown: ['Make the area a required dropdown at checkout', '{pct}% of Greater Cairo orders have no area today.'],
  remit: ['Remit cash on delivery to the store within 24 hours', 'Every day, from the first week of the launch.'],
  prepaid: ['Offer cheaper delivery for card and wallet payment', 'Card orders arrive {card}% of the time against {cod}% for cash.'],
  weekly: ['Publish weekly region numbers to the store', 'Delivered share, days to deliver, cash remitted.'],
  targets: ['Hit the 90-day targets, then add {next}', 'Delivered share {success}%, {within2}% within two days, no order overdue more than 7 days.'],
  signStores: ['Use the results to sign more stores in {region}', 'Show the before and after from this study.'],
  setupNetwork: ['Network: add hub {code} and move the region zones to it', 'Zones: {zones}.'],
  setupPricing: ['Pricing: match the store\'s delivery fees in the rate card', 'Today the store charges about EGP {feeMin}–{feeMax} in the region.'],
  setupPromises: ['Promises: next-day for the core areas, 48 hours for the rest', 'Set the zone SLA hours to match.'],
  setupForecast: ['Forecast: enter the campaign calendar', 'So the forecast staffs freelancers for {avg}–{max} orders on those days.'],
  setupIntegrity: ['Integrity: switch on order confirmation and address checks', 'For this store\'s cash orders.'],
  setupBrand: ['Brand portal: daily cash remittance and the region dashboard', 'Give the store the same numbers we track.'],
};

const fill = (s: string, p: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k] ?? ''));

export function generateTasks(s: MarketSummary): GeneratedTask[] {
  const out: GeneratedTask[] = [];
  const add = (phase: TaskPhase, key: string, params: Record<string, string | number>, ownerRole: string, dueInDays: number) => {
    const [t, d] = EN[key];
    out.push({ phase, templateKey: key, templateParams: params, title: fill(t, params).slice(0, 200), detail: fill(d, params), ownerRole, dueInDays });
  };
  const pos = (k: string) => s.positions.find((p) => p.key === k);

  // Rescue this week.
  const rtw = pos('RTW');
  if (rtw) add('RESCUE', 'rescueRtw', { n: rtw.n, value: egp(rtw.valueCents), days: rtw.medianDays ?? 0 }, 'OPS_MANAGER', 3);
  const ofd = pos('OFD');
  if (ofd) add('RESCUE', 'rescueOfd', { n: ofd.n, value: egp(ofd.valueCents), days: ofd.medianDays ?? 0 }, 'DISPATCHER', 5);
  const failed = pos('FAILED');
  if (failed) add('RESCUE', 'rescueFailed', { n: failed.n, value: egp(failed.valueCents) }, 'HUB_OPERATOR', 2);
  const un = pos('UNASSIGNED');
  if (un) add('RESCUE', 'rescueUnassigned', { n: un.n, value: egp(un.valueCents), days: un.medianDays ?? 0 }, 'DISPATCHER', 1);
  if (s.pending.n) add('RESCUE', 'rescuePending', { n: s.pending.n, over3: s.pending.over3, value: egp(s.pending.valueCents) }, 'SUPPORT', 1);
  if (s.duplicateCancellations) add('RESCUE', 'rescueDuplicates', { n: s.duplicateCancellations }, 'SUPPORT', 7);
  const company = s.couriers.find((c) => c.company);
  if (company) add('RESCUE', 'rescueCompany', { courier: company.name, n: company.n, ofd: company.outForDelivery, value: egp(company.ofdValueCents) }, 'FINANCE', 7);
  if (ofd) add('RESCUE', 'rescueRule', {}, 'OPS_MANAGER', 3);

  const rec = s.recommendation;
  if (!rec) return out;
  const region = CLUSTER_BY_KEY.get(rec.cluster)!;
  const anchor = AREA_BY_KEY.get(rec.anchorArea);
  const names = (phase: '1a' | '1b') => rec.areas.filter((a) => a.phase === phase).map((a) => AREA_BY_KEY.get(a.key)?.nameEn ?? a.key).join(', ');
  const sz = rec.sizing;

  // Weeks 1–2.
  add('WEEKS_1_2', 'hub', { area: anchor?.nameEn ?? rec.anchorArea, areaKey: rec.anchorArea, hub: rec.proposedHub.nearestHub?.name ?? '—', km: rec.proposedHub.nearestHub?.km ?? 0, code: rec.proposedHub.code }, 'OPS_MANAGER', 14);
  add('WEEKS_1_2', 'hire', { fullTime: sz.fullTimeHeroes, freelancers: sz.freelancers, normalDay: Math.round(sz.normalDay), max: sz.campaignMax, drops: sz.dropsPerHero }, 'OPS_MANAGER', 14);
  add('WEEKS_1_2', 'confirmCod', {}, 'SUPPORT', 10);

  // Weeks 3–6.
  const core = names('1a');
  const satellites = names('1b');
  add('WEEKS_3_6', 'promise', { core, satellites: satellites || '—', cluster: rec.cluster }, 'OPS_MANAGER', 28);
  add('WEEKS_3_6', 'campaignCalendar', {}, 'OPS_MANAGER', 28);
  if (s.classification.unknownSharePct > 0) add('WEEKS_3_6', 'areaDropdown', { pct: Math.round(s.classification.unknownSharePct * 10) / 10 }, 'SUPPORT', 35);
  add('WEEKS_3_6', 'remit', {}, 'FINANCE', 21);

  // Weeks 7–12.
  const card = s.payments.find((p) => p.key === 'CARD');
  const cod = s.payments.find((p) => p.key === 'COD');
  if (card && cod) add('WEEKS_7_12', 'prepaid', { card: Math.round(card.deliveredPct), cod: Math.round(cod.deliveredPct) }, 'OPS_MANAGER', 63);
  add('WEEKS_7_12', 'weekly', {}, 'OPS_MANAGER', 56);
  const nextRegion = rec.next.find((n) => n.stage === 'phase2');
  const target = (k: string) => rec.targets.find((t) => t.key === k)?.day90 ?? 0;
  add('WEEKS_7_12', 'targets', { next: nextRegion ? CLUSTER_BY_KEY.get(nextRegion.cluster)!.nameEn : '—', nextKey: nextRegion?.cluster ?? '', success: target('success'), within2: target('within2') }, 'OPS_MANAGER', 84);
  add('WEEKS_7_12', 'signStores', { region: region.nameEn, cluster: rec.cluster }, 'OPS_MANAGER', 84);

  // Set up in GoTurtle.
  const fees = rec.feesByArea.map((f) => f.feeCents).filter((f) => f > 0);
  add('SETUP', 'setupNetwork', { code: rec.proposedHub.code, zones: rec.networkZones.join(', ') || '—' }, 'OPS_MANAGER', 10);
  if (fees.length) add('SETUP', 'setupPricing', { feeMin: Math.round(Math.min(...fees) / 100), feeMax: Math.round(Math.max(...fees) / 100) }, 'FINANCE', 10);
  add('SETUP', 'setupPromises', {}, 'OPS_MANAGER', 14);
  add('SETUP', 'setupForecast', { avg: Math.round(sz.campaignAvg), max: sz.campaignMax }, 'OPS_MANAGER', 14);
  add('SETUP', 'setupIntegrity', {}, 'OPS_MANAGER', 7);
  add('SETUP', 'setupBrand', {}, 'FINANCE', 21);
  return out;
}
