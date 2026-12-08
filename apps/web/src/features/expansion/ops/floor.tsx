import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2 } from 'lucide-react';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Checkbox, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { Code, ScanBox } from '../ui';
import type { FulfilmentOrder, Inbound, PutAwayRow, StockRow } from '../types';
import '../i18n';

const digits = (v: string) => v.replace(/\D/g, '');
const invalidate = (qc: ReturnType<typeof useQueryClient>) => void qc.invalidateQueries({ queryKey: ['fulfillment'] });

/** Count an inbound shipment in: sellable and damaged per line, optionally closing it. */
export function ReceiveModal({ inbound, onClose }: { inbound: Inbound; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['fulfillment', 'inbound', inbound.id], queryFn: () => api<Inbound>(`/fulfillment/inbounds/${inbound.id}`) });
  const [qty, setQty] = useState<Record<string, { good: string; bad: string }>>({});
  const [complete, setComplete] = useState(true);
  const [note, setNote] = useState('');
  const items = detail.data?.items ?? [];
  const value = (id: string, remaining: number) => qty[id] ?? { good: String(Math.max(remaining, 0)), bad: '0' };
  const save = useMutation({
    mutationFn: () => api<Inbound>(`/fulfillment/inbounds/${inbound.id}/receive`, {
      method: 'POST',
      body: {
        complete,
        note: note.trim() || undefined,
        lines: items.map((i) => {
          const v = value(i.productId, i.expectedQty - i.receivedQty - i.damagedQty);
          return { productId: i.productId, receivedQty: Number(v.good || 0), damagedQty: Number(v.bad || 0) };
        }).filter((l) => l.receivedQty + l.damagedQty > 0),
      },
    }),
    onSuccess: () => { toast.success(t('exp.wh.received')); invalidate(qc); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="lg" title={t('exp.wh.receiveTitle', { code: inbound.code })}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} disabled={!items.length} onClick={() => save.mutate()}>{t('exp.wh.receive')}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-500">{inbound.brand?.name}{inbound.reference ? ` · ${inbound.reference}` : ''}</p>
        <div className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
          {detail.isLoading && <div className="h-20 animate-pulse bg-ink-50 dark:bg-ink-800" />}
          {items.map((i) => {
            const remaining = i.expectedQty - i.receivedQty - i.damagedQty;
            const v = value(i.productId, remaining);
            return (
              <div key={i.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{i.name}</p>
                  <p className="text-xs text-ink-500"><Code>{i.sku}</Code> · {t('exp.wh.expectedOf', { done: num(i.receivedQty + i.damagedQty), n: num(i.expectedQty) })}</p>
                </div>
                <div className="flex gap-2">
                  <Field label={t('exp.wh.receiveGood')} className="w-24">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={v.good} onChange={(e) => setQty({ ...qty, [i.productId]: { ...v, good: digits(e.target.value) } })} />}</Field>
                  <Field label={t('exp.wh.receiveDamaged')} className="w-24">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={v.bad} onChange={(e) => setQty({ ...qty, [i.productId]: { ...v, bad: digits(e.target.value) } })} />}</Field>
                </div>
              </div>
            );
          })}
        </div>
        <div>
          <Checkbox checked={complete} onChange={(e) => setComplete(e.target.checked)} label={t('exp.wh.receiveComplete')} />
          <p className="ms-6 mt-0.5 text-xs text-ink-500">{t('exp.wh.receiveCompleteHint')}</p>
        </div>
        <Field label={t('common.notes')}>{(id) => <Textarea id={id} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

/** One line on the receiving dock: confirm (or change) the bin and quantity, then put it away. */
export function PutAwayRowForm({ row, warehouseId }: { row: PutAwayRow & { brand?: { name: string } | null }; warehouseId: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [bin, setBin] = useState(row.suggestedBin ?? '');
  const [qty, setQty] = useState(String(row.qty));
  const save = useMutation({
    mutationFn: () => api('/fulfillment/putaway', { method: 'POST', body: { warehouseId, productId: row.productId, location: bin.trim().toUpperCase(), qty: Number(qty) } }),
    onSuccess: () => { toast.success(t('exp.wh.putawayDone', { n: num(Number(qty)), bin: bin.trim().toUpperCase() })); invalidate(qc); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = bin.trim().length > 0 && Number(qty) >= 1 && Number(qty) <= row.qty;
  return (
    <form className="flex flex-col gap-3 p-4 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); if (valid) save.mutate(); }}>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{row.name}</p>
        <p className="text-xs text-ink-500"><Code>{row.sku}</Code>{row.brand?.name ? ` · ${row.brand.name}` : ''} · {t('exp.units', { n: num(row.qty) })}</p>
      </div>
      <div className="flex items-end gap-2">
        <Field label={row.suggestedBin ? t('exp.wh.suggested') : t('exp.col.bin')} className="w-32">{(id) => <Input id={id} className="ltr font-mono uppercase" value={bin} maxLength={40} onChange={(e) => setBin(e.target.value)} placeholder="A-01-01" />}</Field>
        <Field label={t('exp.col.qty')} className="w-20">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={qty} onChange={(e) => setQty(digits(e.target.value))} />}</Field>
        <Button type="submit" disabled={!valid} loading={save.isPending}>{t('exp.wh.putaway')}</Button>
      </div>
    </form>
  );
}

/** Pack station: scan every unit into the box, weigh, hand off. The delivery order is created on hand-off. */
export function PackModal({ order, onClose }: { order: FulfilmentOrder; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['fulfillment', 'order', order.id], queryFn: () => api<FulfilmentOrder>(`/fulfillment/orders/${order.id}`) });
  const items = detail.data?.items ?? [];
  const [scans, setScans] = useState<Record<string, number>>({});
  const [codes, setCodes] = useState<Record<string, number>>({});
  const [weight, setWeight] = useState(String(order.weightGrams || ''));
  const [feedback, setFeedback] = useState<{ code: string; ok: boolean; message: string; at: number } | null>(null);
  const scanned = Object.values(scans).reduce((a, b) => a + b, 0);
  const complete = items.length > 0 && items.every((i) => (scans[i.productId] ?? 0) === i.qty);
  const onCode = (raw: string) => {
    const code = raw.trim();
    const item = items.find((i) => i.barcode === code || i.sku.toUpperCase() === code.toUpperCase());
    if (!item) {
      const message = t('exp.wh.packUnknown', { code });
      setFeedback({ code, ok: false, message, at: Date.now() });
      toast.error(message);
      return;
    }
    const have = scans[item.productId] ?? 0;
    if (have >= item.qty) {
      const message = t('exp.wh.packOver', { sku: item.sku });
      setFeedback({ code, ok: false, message, at: Date.now() });
      toast.error(message);
      return;
    }
    setScans({ ...scans, [item.productId]: have + 1 });
    setCodes({ ...codes, [code]: (codes[code] ?? 0) + 1 });
    setFeedback({ code, ok: true, message: `${item.sku} ${have + 1}/${item.qty}`, at: Date.now() });
  };
  const save = useMutation({
    mutationFn: () => api<FulfilmentOrder>(`/fulfillment/orders/${order.id}/pack`, {
      method: 'POST',
      body: { scans: scanned ? Object.entries(codes).map(([code, qty]) => ({ code, qty })) : undefined, weightGrams: Number(weight) || undefined },
    }),
    onSuccess: (r) => { toast.success(t('exp.wh.packed', { tn: r.order?.trackingNumber ?? r.code })); invalidate(qc); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="lg" title={t('exp.wh.packTitle', { code: order.code })}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} disabled={!items.length || (scanned > 0 && !complete)} onClick={() => save.mutate()}>{t('exp.wh.pack')}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-500">{t('exp.wh.packScanHint')}</p>
        <ScanBox onCode={onCode} continuous feedback={feedback} placeholder={t('exp.wh.packScanPlaceholder')} />
        <div className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
          {items.map((i) => {
            const have = scans[i.productId] ?? 0;
            return (
              <div key={i.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0"><p className="truncate font-medium">{i.name}</p><p className="text-xs text-ink-500"><Code>{i.sku}</Code>{i.barcode && <span className="ltr ms-2 inline-block">{i.barcode}</span>}</p></div>
                <span className={cn('shrink-0 font-display text-lg font-bold tabular-nums', have === i.qty ? 'text-turtle-700 dark:text-turtle-300' : 'text-ink-400')}>{num(have)} / {num(i.qty)}</span>
              </div>
            );
          })}
        </div>
        {complete && <p className="flex items-center gap-2 text-sm font-medium text-turtle-700 dark:text-turtle-300"><CheckCircle2 className="h-4 w-4" />{t('exp.wh.packMatch')}</p>}
        <Field label={t('exp.wh.packWeight')} className="sm:w-56">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={weight} onChange={(e) => setWeight(digits(e.target.value))} />}</Field>
      </div>
    </Modal>
  );
}

/** A shipped order came back: split each line between sellable stock and damaged quarantine. */
export function ReturnModal({ order, onClose }: { order: FulfilmentOrder; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ['fulfillment', 'order', order.id], queryFn: () => api<FulfilmentOrder>(`/fulfillment/orders/${order.id}`) });
  const items = detail.data?.items ?? [];
  const [qty, setQty] = useState<Record<string, { good: string; bad: string }>>({});
  const [note, setNote] = useState('');
  const value = (id: string, n: number) => qty[id] ?? { good: String(n), bad: '0' };
  const save = useMutation({
    mutationFn: () => api(`/fulfillment/orders/${order.id}/return`, {
      method: 'POST',
      body: { note: note.trim() || undefined, lines: items.map((i) => { const v = value(i.productId, i.qty); return { productId: i.productId, restockQty: Number(v.good || 0), damagedQty: Number(v.bad || 0) }; }) },
    }),
    onSuccess: () => { toast.success(t('exp.wh.returned')); invalidate(qc); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="lg" title={`${t('exp.wh.returnToStock')} · ${order.code}`}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} disabled={!items.length} onClick={() => save.mutate()}>{t('exp.wh.returnToStock')}</Button></>}>
      <div className="space-y-4">
        <div className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
          {items.map((i) => {
            const v = value(i.productId, i.qty);
            return (
              <div key={i.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1"><p className="truncate font-medium">{i.name}</p><p className="text-xs text-ink-500"><Code>{i.sku}</Code> · {t('exp.units', { n: num(i.qty) })}</p></div>
                <div className="flex gap-2">
                  <Field label={t('exp.wh.receiveGood')} className="w-24">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={v.good} onChange={(e) => setQty({ ...qty, [i.productId]: { ...v, good: digits(e.target.value) } })} />}</Field>
                  <Field label={t('exp.wh.receiveDamaged')} className="w-24">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={v.bad} onChange={(e) => setQty({ ...qty, [i.productId]: { ...v, bad: digits(e.target.value) } })} />}</Field>
                </div>
              </div>
            );
          })}
        </div>
        <Field label={t('common.notes')}>{(id) => <Textarea id={id} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

const REASONS = ['CYCLE_COUNT', 'FOUND', 'LOST', 'CORRECTION'] as const;

/** Cycle count of one product in one bin: the counted number replaces the book number. */
export function CountModal({ row, warehouseId, onClose }: { row: StockRow; warehouseId: string; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [counted, setCounted] = useState(String(row.onHand));
  const [reason, setReason] = useState<(typeof REASONS)[number]>('CYCLE_COUNT');
  const [note, setNote] = useState('');
  const diff = Number(counted || 0) - row.onHand;
  const save = useMutation({
    mutationFn: () => api('/fulfillment/stock/counts', { method: 'POST', body: { warehouseId, reason, note: note.trim() || undefined, lines: [{ productId: row.productId, location: row.locationCode, countedQty: Number(counted || 0) }] } }),
    onSuccess: () => { toast.success(t('exp.wh.countSaved')); invalidate(qc); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="sm" title={t('exp.wh.countTitle', { sku: row.sku, bin: row.locationCode })}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} disabled={counted === ''} onClick={() => save.mutate()}>{t('action.save')}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-500">{row.name} · {t('exp.wh.book', { n: num(row.onHand) })}{row.reserved ? ` · ${t('exp.col.reserved')} ${num(row.reserved)}` : ''}</p>
        <Field label={t('exp.wh.counted')} hint={diff ? `${diff > 0 ? '+' : ''}${num(diff)}` : undefined}>{(id) => <Input id={id} className="ltr" inputMode="numeric" autoFocus value={counted} onChange={(e) => setCounted(digits(e.target.value))} />}</Field>
        <Field label={t('exp.wh.reason')}>{(id) => <Select id={id} value={reason} onChange={(e) => setReason(e.target.value as typeof reason)} options={REASONS.map((r) => ({ value: r, label: t(`exp.wh.reason.${r}`) }))} />}</Field>
        <Field label={t('common.notes')}>{(id) => <Textarea id={id} rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

/** Adds a grid of storage bins (zone-aisle-bin), skipping codes that already exist. */
export function GenerateBinsModal({ warehouseId, existingZones, onClose }: { warehouseId: string; existingZones: string[]; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const nextZone = useMemo(() => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').find((z) => !existingZones.includes(z)) ?? 'A', [existingZones]);
  const [f, setF] = useState({ zone: nextZone, aisles: '2', bins: '6' });
  const save = useMutation({
    mutationFn: () => api<{ created: number }>(`/fulfillment/warehouses/${warehouseId}/locations/generate`, { method: 'POST', body: { zone: f.zone.toUpperCase(), aisles: Number(f.aisles), binsPerAisle: Number(f.bins) } }),
    onSuccess: (r) => { toast.success(t('exp.wh.generated', { n: num(r.created ?? 0) })); invalidate(qc); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = /^[A-Za-z]{1,2}$/.test(f.zone) && Number(f.aisles) >= 1 && Number(f.aisles) <= 40 && Number(f.bins) >= 1 && Number(f.bins) <= 50;
  return (
    <Modal open onClose={onClose} size="sm" title={t('exp.wh.generate')}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button disabled={!valid} loading={save.isPending} onClick={() => save.mutate()}>{t('exp.wh.generate')}</Button></>}>
      <div className="grid grid-cols-3 gap-3">
        <Field label={t('exp.wh.zone')}>{(id) => <Input id={id} className="ltr uppercase" maxLength={2} value={f.zone} onChange={(e) => setF({ ...f, zone: e.target.value.replace(/[^A-Za-z]/g, '') })} />}</Field>
        <Field label={t('exp.wh.aisles')}>{(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.aisles} onChange={(e) => setF({ ...f, aisles: digits(e.target.value) })} />}</Field>
        <Field label={t('exp.wh.binsPerAisle')}>{(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.bins} onChange={(e) => setF({ ...f, bins: digits(e.target.value) })} />}</Field>
      </div>
      {valid && <p className="mt-3 text-sm text-ink-500">{t('exp.wh.generatePreview', { first: `${f.zone.toUpperCase()}-01-01`, last: `${f.zone.toUpperCase()}-${String(f.aisles).padStart(2, '0')}-${String(f.bins).padStart(2, '0')}`, n: num(Number(f.aisles) * Number(f.bins)) })}</p>}
    </Modal>
  );
}
