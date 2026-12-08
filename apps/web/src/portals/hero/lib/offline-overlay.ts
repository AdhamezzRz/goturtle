import { ORDER_STATUS_LABELS, type OrderStatus } from '@goturtle/shared';
import type { Dashboard, StopDetail, Today, TodayStop } from '../types';

/**
 * Optimistic view of the hero's day while offline actions wait in the outbox.
 * Pure functions: server data in, server data + "what the hero already did on
 * this phone" out. An item only changes a stop the server still shows open, so
 * once the server has applied it nothing is counted twice.
 */

export interface OverlayItem {
  orderId: string;
  kind: 'deliver' | 'fail';
  state: 'queued' | 'syncing' | 'failed' | 'done';
  /** Status the stop ends in once applied. */
  outcome: OrderStatus;
  /** Amount due at the door. */
  collectCents: number;
  /** Cash that goes into the hero's custody (0 for prepaid / digital payment). */
  cashCents: number;
}

const OPEN: OrderStatus[] = ['ASSIGNED', 'OUT_FOR_DELIVERY'];
const isPending = (i: OverlayItem) => i.state === 'queued' || i.state === 'syncing';
/** Latest item per order (a newer resend replaces a refused one). */
const byOrder = (items: OverlayItem[]) => new Map(items.map((i) => [i.orderId, i]));

type Summary = Today['summary'];

/** Summary after a stop closed with `outcome` (delivered or failed). */
function closeInSummary(s: Summary, kind: OverlayItem['kind'], collectCents: number): Summary {
  return {
    ...s,
    remaining: Math.max(0, s.remaining - 1),
    codToCollectCents: Math.max(0, s.codToCollectCents - collectCents),
    ...(kind === 'deliver'
      ? { delivered: s.delivered + 1, deliveredToday: s.deliveredToday + 1, collectedTodayCents: s.collectedTodayCents + collectCents }
      : { failed: s.failed + 1 }),
  };
}

function closedStop(stop: TodayStop, status: OrderStatus, kind: OverlayItem['kind']): TodayStop {
  return { ...stop, status, statusLabel: ORDER_STATUS_LABELS[status], isOpen: OPEN.includes(status), attempts: kind === 'fail' ? stop.attempts + 1 : stop.attempts };
}

export function overlayToday(today: Today, items: OverlayItem[]): Today {
  if (!items.length) return today;
  const map = byOrder(items);
  let summary = today.summary;
  let changed = false;
  const runsheets = today.runsheets.map((rs) => ({
    ...rs,
    stops: rs.stops.map((stop) => {
      const item = map.get(stop.orderId);
      if (!item) return stop;
      if (item.state === 'failed') {
        changed = true;
        return { ...stop, sync: 'failed' as const };
      }
      if (!isPending(item) || stop.status !== 'OUT_FOR_DELIVERY') return stop;
      changed = true;
      summary = closeInSummary(summary, item.kind, item.collectCents);
      return { ...closedStop(stop, item.outcome, item.kind), sync: 'waiting' as const };
    }),
  }));
  return changed ? { ...today, summary, runsheets } : today;
}

/** The stop screen while its action waits to sync: final status, no more actions. */
export function overlayStop(stop: StopDetail, item: OverlayItem | undefined): StopDetail {
  if (!item || !isPending(item) || stop.status !== 'OUT_FOR_DELIVERY') return stop;
  const status = item.outcome;
  return {
    ...stop,
    status,
    statusLabel: ORDER_STATUS_LABELS[status],
    attempts: item.kind === 'fail' ? stop.attempts + 1 : stop.attempts,
    actions: { outForDelivery: false, deliver: false, fail: false, resendOtp: false, returnToHub: false, startReturn: false, returned: false },
  };
}

/** Cash in hand includes what the hero collected offline (items the server has not applied yet). */
export function overlayDashboard(d: Dashboard, items: OverlayItem[], today: Today | undefined): Dashboard {
  const open = today ? new Set(today.runsheets.flatMap((r) => r.stops).filter((s) => s.status === 'OUT_FOR_DELIVERY').map((s) => s.orderId)) : null;
  const pending = items.filter((i) => isPending(i) && i.kind === 'deliver' && (!open || open.has(i.orderId)));
  if (!pending.length) return d;
  const cash = pending.reduce((sum, i) => sum + i.cashCents, 0);
  const collected = pending.reduce((sum, i) => sum + i.collectCents, 0);
  const onHand = d.cash.onHandCents + cash;
  const usedPct = d.cash.limitCents > 0 ? Math.round((onHand / d.cash.limitCents) * 100) : d.cash.usedPct;
  return {
    ...d,
    cash: { ...d.cash, onHandCents: onHand, usedPct, warning: d.cash.limitCents > 0 && onHand >= d.cash.limitCents ? 'OVER_LIMIT' : d.cash.limitCents > 0 && onHand >= d.cash.limitCents * 0.8 && d.cash.warning === 'OK' ? 'NEAR_LIMIT' : d.cash.warning },
    today: { ...d.today, deliveries: d.today.deliveries + pending.length, codCollectedCents: d.today.codCollectedCents + collected },
  };
}

/**
 * The server confirmed an action (stop detail in the response): bring the cached
 * agenda in line right away, before the refetch lands.
 */
export function applyStopResult(today: Today, stop: StopDetail, kind: OverlayItem['kind']): Today {
  let summary = today.summary;
  let changed = false;
  const runsheets = today.runsheets.map((rs) => ({
    ...rs,
    stops: rs.stops.map((s) => {
      if (s.orderId !== stop.id) return s;
      changed = true;
      if (s.isOpen && !OPEN.includes(stop.status)) summary = closeInSummary(summary, kind, s.collectCents);
      const { sync: _sync, ...rest } = s;
      return { ...rest, status: stop.status, statusLabel: stop.statusLabel, isOpen: OPEN.includes(stop.status), attempts: stop.attempts };
    }),
  }));
  return changed ? { ...today, summary, runsheets } : today;
}

/** Cash custody right after the server confirmed a cash delivery (until the dashboard refetch). */
export function addCashInHand(d: Dashboard, cashCents: number): Dashboard {
  if (!cashCents) return d;
  return { ...d, cash: { ...d.cash, onHandCents: d.cash.onHandCents + cashCents } };
}
