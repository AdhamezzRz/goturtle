import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, Clock, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { cairoToday, num, pct } from '@/lib/format';
import { useQueryState } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Skeleton, StatusBadge, Tabs, type Column } from '@/components/ui';
import { ChipGroup, Notice, RequirePermission, Stat, StatGrid, useZones } from '@/portals/ops/components/opsb';
import type { OrderStatus } from '@goturtle/shared';
import { Amount, egpToCents, Ltr, M2State, useDayLabel, useSlotLabel, useZoneName } from '../ui';
import type { DeliverySlotRow, SlotAvailability, SlotBoard, SlotOption, SlotReport, SlotReportRow } from '../types';
import '../i18n';

export default function TimeSlotsPage() {
  return (
    <RequirePermission permission="network.read">
      <Inner />
    </RequirePermission>
  );
}

function Inner() {
  const { t } = useI18n();
  const zones = useZones();
  const [f, setF] = useQueryState({ tab: 'windows', zoneId: '', day: cairoToday(), from: cairoToday(-29), to: cairoToday() });
  const list = useQuery({ queryKey: ['m2', 'slots', 'enabled'], queryFn: () => api<{ enabled: boolean; data: DeliverySlotRow[] }>('/time-slots') });
  // Default to the first zone that already has windows (else the first zone).
  const zoneId = f.zoneId || zones.data?.find((z) => list.data?.data.some((s) => s.zoneId === z.id))?.id || zones.data?.[0]?.id || '';
  const tab = (['windows', 'board', 'report'].includes(f.tab) ? f.tab : 'windows') as 'windows' | 'board' | 'report';
  return (
    <div>
      <PageHeader title={t('m2.slot.title')} subtitle={t('m2.slot.subtitle')} />
      {list.data && !list.data.enabled && (
        <Notice tone="warning" className="mb-4">{t('m2.disabledBanner')} <Link to="/ops/settings?tab=money2" className="font-semibold underline">{t('m2.openSettings')}</Link></Notice>
      )}
      <Tabs className="mb-4" value={tab} onChange={(v) => setF({ tab: v })} tabs={[{ value: 'windows', label: t('m2.slot.tab.windows') }, { value: 'board', label: t('m2.slot.tab.board') }, { value: 'report', label: t('m2.slot.tab.report') }]} />
      {tab === 'windows' && <Windows zoneId={zoneId} onZone={(z) => setF({ zoneId: z })} />}
      {tab === 'board' && <Board day={f.day} zoneId={f.zoneId} onChange={setF} />}
      {tab === 'report' && <Report from={f.from} to={f.to} zoneId={f.zoneId} onChange={setF} />}
    </div>
  );
}

function ZoneSelect({ value, onChange, allowAll }: { value: string; onChange: (v: string) => void; allowAll?: boolean }) {
  const { t, pick } = useI18n();
  const zones = useZones();
  return (
    <Select
      aria-label={t('m2.zone')}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={allowAll ? t('m2.anyZone') : undefined}
      options={(zones.data ?? []).map((z) => ({ value: z.id, label: `${pick(z, 'name')} · ${z.code}` }))}
    />
  );
}

// ---------------------------------------------------------------- windows + 7-day grid

function Windows({ zoneId, onZone }: { zoneId: string; onZone: (z: string) => void }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const label = useSlotLabel();
  const dayLabel = useDayLabel();
  const manage = can('network.manage');
  const slots = useQuery({ queryKey: ['m2', 'slots', zoneId], queryFn: () => api<{ enabled: boolean; data: DeliverySlotRow[] }>('/time-slots', { query: { zoneId } }), enabled: !!zoneId });
  const avail = useQuery({ queryKey: ['m2', 'slots', 'avail', zoneId], queryFn: () => api<SlotAvailability>('/time-slots/availability', { query: { zoneId, days: 7 } }), enabled: !!zoneId });
  const [editing, setEditing] = useState<DeliverySlotRow | 'new' | null>(null);
  const [removing, setRemoving] = useState<DeliverySlotRow | null>(null);
  const [cell, setCell] = useState<{ slot: SlotOption; day: string } | null>(null);
  const invalidate = () => void qc.invalidateQueries({ queryKey: ['m2', 'slots'] });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/time-slots/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('m2.slot.removed')); setRemoving(null); invalidate(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const today = cairoToday();
  const columns: Column<DeliverySlotRow>[] = [
    { key: 'window', header: t('m2.slot.window'), cell: (s) => <div><p className="font-semibold text-ink-900 dark:text-white">{label(s)}</p><Ltr className="text-xs text-ink-500">{s.start}–{s.end}</Ltr></div> },
    { key: 'capacity', header: t('m2.slot.capacity'), align: 'end', cell: (s) => num(s.capacity) },
    { key: 'price', header: t('m2.slot.price'), align: 'end', cell: (s) => (s.priceCents ? <Amount cents={s.priceCents} /> : <span className="text-ink-400">{t('m2.slot.free')}</span>) },
    { key: 'days', header: t('m2.slot.days'), hideBelow: 'md', cell: (s) => (s.weekdays?.length ? s.weekdays.map((d) => t(`m2.weekday.${d}`)).join('، ') : t('m2.everyDay')) },
    { key: 'active', header: t('m2.status'), cell: (s) => (s.isActive ? <M2State value="on" /> : <Badge tone="neutral">{t('m2.slot.inactive')}</Badge>) },
    {
      key: 'actions', header: '', align: 'end', cell: (s) => manage ? (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} aria-label={t('m2.edit')} onClick={() => setEditing(s)} />
          <Button size="sm" variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} aria-label={t('m2.delete')} onClick={() => setRemoving(s)} />
        </div>
      ) : null,
    },
  ];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 sm:max-w-xs"><ZoneSelect value={zoneId} onChange={onZone} /></div>
        {manage && <Button icon={<Plus className="h-4 w-4" />} disabled={!zoneId} onClick={() => setEditing('new')}>{t('m2.slot.new')}</Button>}
      </div>
      <DataTable
        columns={columns}
        rows={slots.data?.data}
        rowKey={(s) => s.id}
        loading={slots.isLoading}
        error={slots.error}
        onRetry={() => slots.refetch()}
        onRowClick={manage ? (s) => setEditing(s) : undefined}
        empty={<EmptyState icon={<Clock className="h-7 w-7" />} title={t('m2.slot.empty')} />}
        mobileCard={(s) => (
          <div className="flex items-center justify-between gap-2">
            <div><p className="font-semibold">{label(s)}</p><p className="text-xs text-ink-500">{t('m2.perDay', { n: num(s.capacity) })} · {s.priceCents ? <Amount cents={s.priceCents} /> : t('m2.slot.free')}</p></div>
            {s.isActive ? <M2State value="on" /> : <Badge tone="neutral">{t('m2.slot.inactive')}</Badge>}
          </div>
        )}
      />
      <h2 className="mb-2 mt-6 text-sm font-bold uppercase tracking-wide text-ink-500">{t('m2.slot.week')}</h2>
      {avail.isLoading ? <Skeleton className="h-40" /> : !avail.data?.days.length ? (
        <Card><EmptyState icon={<CalendarClock className="h-7 w-7" />} title={t('m2.slot.empty')} /></Card>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-ink-100 bg-white dark:border-ink-800 dark:bg-ink-900">
          <table className="w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-ink-100 text-xs text-ink-500 dark:border-ink-800">
                <th className="px-3 py-2 text-start font-semibold">{t('m2.slot.window')}</th>
                {avail.data.days.map((d) => <th key={d.day} className="px-2 py-2 text-center font-semibold">{dayLabel(d.day, today)}</th>)}
              </tr>
            </thead>
            <tbody>
              {(slots.data?.data ?? []).filter((s) => s.isActive).map((s) => (
                <tr key={s.id} className="border-b border-ink-50 last:border-0 dark:border-ink-800/60">
                  <td className="whitespace-nowrap px-3 py-2 font-medium">{label(s)}</td>
                  {avail.data!.days.map((d) => {
                    const o = d.slots.find((x) => x.slotId === s.id);
                    if (!o) return <td key={d.day} className="px-2 py-2 text-center text-ink-300">—</td>;
                    const ratio = o.capacity ? o.booked / o.capacity : 1;
                    return (
                      <td key={d.day} className="px-1.5 py-1.5 text-center">
                        <button
                          type="button"
                          disabled={!manage}
                          onClick={() => setCell({ slot: o, day: d.day })}
                          className={cn(
                            'w-full rounded-lg px-2 py-1.5 text-xs font-semibold tabular-nums ring-1 ring-inset transition',
                            o.reason === 'CLOSED' ? 'bg-ink-100 text-ink-400 ring-ink-200 line-through dark:bg-ink-800 dark:ring-ink-700'
                              : ratio >= 1 ? 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-950 dark:text-red-300 dark:ring-red-900'
                                : ratio >= 0.75 ? 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900'
                                  : 'bg-turtle-50 text-turtle-800 ring-turtle-100 dark:bg-turtle-950 dark:text-turtle-200 dark:ring-turtle-900',
                            manage && 'hover:ring-2',
                          )}
                        >
                          <span className="ltr inline-block">{num(o.booked)}/{num(o.capacity)}</span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <SlotModal zoneId={zoneId} slot={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={invalidate} />}
      {cell && <DayModal cell={cell} onClose={() => setCell(null)} onSaved={invalidate} />}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} danger loading={remove.isPending} title={t('m2.delete')} description={removing ? t('m2.slot.removeConfirm', { label: label(removing) }) : ''} confirmLabel={t('m2.delete')} onConfirm={() => removing && remove.mutate(removing.id)} />
    </>
  );
}

function SlotModal({ zoneId, slot, onClose, onSaved }: { zoneId: string; slot: DeliverySlotRow | null; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const [v, setV] = useState({ start: slot?.start ?? '10:00', end: slot?.end ?? '13:00', capacity: String(slot?.capacity ?? 20), price: slot ? String(slot.priceCents / 100) : '0', weekdays: slot?.weekdays ?? [], isActive: slot?.isActive ?? true });
  const save = useMutation({
    mutationFn: () => {
      const body = { start: v.start, end: v.end, capacity: Number(v.capacity) || 1, priceCents: egpToCents(v.price) ?? 0, weekdays: v.weekdays.length ? [...v.weekdays].sort() : null, isActive: v.isActive };
      return slot ? api(`/time-slots/${slot.id}`, { method: 'PATCH', body }) : api('/time-slots', { method: 'POST', body: { ...body, zoneId } });
    },
    onSuccess: () => { toast.success(t('m2.slot.saved')); onSaved(); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="md" title={slot ? t('m2.edit') : t('m2.slot.new')} footer={<><Button variant="outline" onClick={onClose}>{t('m2.cancel')}</Button><Button loading={save.isPending} disabled={!v.start || !v.end} onClick={() => save.mutate()}>{t('m2.save')}</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('m2.slot.start')}>{(id) => <Input id={id} type="time" step={900} className="ltr" value={v.start} onChange={(e) => setV((s) => ({ ...s, start: e.target.value }))} />}</Field>
          <Field label={t('m2.slot.end')}>{(id) => <Input id={id} type="time" step={900} className="ltr" value={v.end} onChange={(e) => setV((s) => ({ ...s, end: e.target.value }))} />}</Field>
          <Field label={t('m2.slot.capacity')}>{(id) => <Input id={id} inputMode="numeric" className="ltr" value={v.capacity} onChange={(e) => setV((s) => ({ ...s, capacity: e.target.value.replace(/\D/g, '') }))} />}</Field>
          <Field label={t('m2.slot.price')}>{(id) => <Input id={id} inputMode="decimal" className="ltr" value={v.price} onChange={(e) => setV((s) => ({ ...s, price: e.target.value }))} trailing={<span className="text-xs font-semibold">{t('m2.egp')}</span>} />}</Field>
        </div>
        <div>
          <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('m2.slot.days')} <span className="text-xs font-normal text-ink-400">({t('m2.everyDay')} = —)</span></p>
          <ChipGroup ariaLabel={t('m2.slot.days')} value={v.weekdays} onChange={(w) => setV((s) => ({ ...s, weekdays: w }))} options={[6, 0, 1, 2, 3, 4, 5].map((w) => ({ value: w, label: t(`m2.weekday.${w}`) }))} />
        </div>
        <Checkbox checked={v.isActive} onChange={(e) => setV((s) => ({ ...s, isActive: e.target.checked }))} label={t('m2.sur.active')} />
      </div>
    </Modal>
  );
}

function DayModal({ cell, onClose, onSaved }: { cell: { slot: SlotOption; day: string }; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n();
  const label = useSlotLabel();
  const dayLabel = useDayLabel();
  const [capacity, setCapacity] = useState(String(cell.slot.capacity));
  const [closed, setClosed] = useState(cell.slot.reason === 'CLOSED');
  const save = useMutation({
    mutationFn: () => api(`/time-slots/${cell.slot.slotId}/days/${cell.day}`, { method: 'PUT', body: { capacity: capacity === '' ? null : Number(capacity), isClosed: closed } }),
    onSuccess: () => { toast.success(t('m2.saved')); onSaved(); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open onClose={onClose} size="sm" title={t('m2.slot.dayEdit', { label: label(cell.slot), day: dayLabel(cell.day, cairoToday()) })} footer={<><Button variant="outline" onClick={onClose}>{t('m2.cancel')}</Button><Button loading={save.isPending} onClick={() => save.mutate()}>{t('m2.save')}</Button></>}>
      <div className="space-y-4">
        <p className="text-sm text-ink-500">{t('m2.slot.bookedN')}: <span className="ltr inline-block font-semibold">{num(cell.slot.booked)}</span></p>
        <Field label={t('m2.slot.dayCapacity')}>{(id) => <Input id={id} inputMode="numeric" className="ltr" value={capacity} onChange={(e) => setCapacity(e.target.value.replace(/\D/g, ''))} />}</Field>
        <Checkbox checked={closed} onChange={(e) => setClosed(e.target.checked)} label={t('m2.slot.dayClosed')} />
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- board

function Board({ day, zoneId, onChange }: { day: string; zoneId: string; onChange: (p: { day?: string; zoneId?: string }) => void }) {
  const { t } = useI18n();
  const label = useSlotLabel();
  const zoneName = useZoneName();
  const q = useQuery({ queryKey: ['m2', 'slots', 'board', day, zoneId], queryFn: () => api<SlotBoard>('/time-slots/board', { query: { day, zoneId: zoneId || undefined } }), refetchInterval: 60_000 });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Field label={t('m2.date')}>{(id) => <Input id={id} type="date" className="ltr" value={day} onChange={(e) => onChange({ day: e.target.value || cairoToday() })} />}</Field>
        <div className="min-w-0 flex-1 sm:max-w-xs"><ZoneSelect value={zoneId} onChange={(z) => onChange({ zoneId: z })} allowAll /></div>
      </div>
      {q.isLoading ? <Skeleton className="h-48" /> : !q.data?.groups.length ? (
        <Card><EmptyState icon={<CalendarClock className="h-7 w-7" />} title={t('m2.slot.boardEmpty')} /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {q.data.groups.map((g) => (
            <Card key={`${g.slotId}`} padded={false}>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 px-4 py-3 dark:border-ink-800">
                <div>
                  <p className="font-display font-bold text-ink-900 dark:text-white">{label(g)}</p>
                  <p className="text-xs text-ink-500">{zoneName(g.zone)}</p>
                </div>
                <div className="flex gap-1.5"><Badge tone="warning">{t('m2.slot.openN', { n: num(g.open) })}</Badge><Badge tone="success">{t('m2.slot.deliveredN', { n: num(g.delivered) })}</Badge></div>
              </div>
              <ul className="divide-y divide-ink-50 dark:divide-ink-800/60">
                {g.orders.map((o) => (
                  <li key={o.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <div className="min-w-0 flex-1">
                      <Link to={`/ops/orders/${o.id}`} className="ltr inline-block font-mono text-xs font-semibold text-turtle-700 hover:underline dark:text-turtle-300">{o.trackingNumber}</Link>
                      <p className="truncate text-xs text-ink-500">{o.recipientName} · {o.hero ? o.hero.name : t('m2.slot.noHero')}</p>
                    </div>
                    {o.atRisk && <Badge tone="danger"><AlertTriangle className="h-3 w-3" />{t('m2.slot.atRisk')}</Badge>}
                    {o.adherence ? <M2State value={o.adherence} /> : <StatusBadge status={o.status as OrderStatus} />}
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- report

function Report({ from, to, zoneId, onChange }: { from: string; to: string; zoneId: string; onChange: (p: { from?: string; to?: string; zoneId?: string }) => void }) {
  const { t } = useI18n();
  const label = useSlotLabel();
  const zoneName = useZoneName();
  const q = useQuery({ queryKey: ['m2', 'slots', 'report', from, to, zoneId], queryFn: () => api<SlotReport>('/time-slots/report', { query: { from, to, zoneId: zoneId || undefined } }) });
  const tot = q.data?.totals;
  const pctOf = (v: number | null | undefined, delivered = 0) => (v === null || v === undefined || !delivered ? '—' : pct(v / 100, 0));
  const columns: Column<SlotReportRow>[] = [
    { key: 'zone', header: t('m2.zone'), cell: (r) => zoneName(r.zone) },
    { key: 'window', header: t('m2.slot.window'), cell: (r) => <span className="font-medium">{label(r)}</span> },
    { key: 'booked', header: t('m2.slot.bookedN'), align: 'end', cell: (r) => num(r.booked) },
    { key: 'delivered', header: t('m2.slot.delivered'), align: 'end', hideBelow: 'md', cell: (r) => num(r.delivered) },
    { key: 'early', header: t('m2.state.EARLY'), align: 'end', hideBelow: 'lg', cell: (r) => num(r.early) },
    { key: 'late', header: t('m2.state.LATE'), align: 'end', hideBelow: 'lg', cell: (r) => <span className={r.late ? 'font-semibold text-red-600' : ''}>{num(r.late)}</span> },
    { key: 'onTime', header: t('m2.slot.onTimePct'), align: 'end', cell: (r) => <span className="font-semibold">{pctOf(r.onTimePct, r.delivered)}</span> },
    { key: 'fees', header: t('m2.slot.fees'), align: 'end', hideBelow: 'xl', cell: (r) => <Amount cents={r.feesCents} /> },
  ];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Field label={t('m2.sur.from')}>{(id) => <Input id={id} type="date" className="ltr" value={from} onChange={(e) => onChange({ from: e.target.value })} />}</Field>
        <Field label={t('m2.sur.to')}>{(id) => <Input id={id} type="date" className="ltr" value={to} onChange={(e) => onChange({ to: e.target.value })} />}</Field>
        <div className="min-w-0 flex-1 sm:max-w-xs"><ZoneSelect value={zoneId} onChange={(z) => onChange({ zoneId: z })} allowAll /></div>
      </div>
      <StatGrid cols={4} className="mb-5">
        <Stat label={t('m2.slot.bookedN')} value={num(tot?.booked ?? 0)} loading={q.isLoading} />
        <Stat label={t('m2.slot.delivered')} value={num(tot?.delivered ?? 0)} loading={q.isLoading} tone="sky" />
        <Stat label={t('m2.slot.onTimePct')} value={pctOf(tot?.onTimePct, tot?.delivered)} loading={q.isLoading} />
        <Stat label={t('m2.slot.fees')} value={<Amount cents={tot?.feesCents ?? 0} />} loading={q.isLoading} tone="sand" />
      </StatGrid>
      <DataTable
        columns={columns}
        rows={q.data?.data}
        rowKey={(r) => `${r.zoneId}-${r.startMinute}-${r.endMinute}`}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={<EmptyState icon={<CalendarClock className="h-7 w-7" />} title={t('m2.slot.reportEmpty')} />}
        mobileCard={(r) => (
          <div className="flex items-center justify-between gap-2">
            <div><p className="font-semibold">{label(r)}</p><p className="text-xs text-ink-500">{zoneName(r.zone)} · {num(r.delivered)}/{num(r.booked)}</p></div>
            <span className="font-display text-lg font-bold">{pctOf(r.onTimePct, r.delivered)}</span>
          </div>
        )}
      />
    </>
  );
}
