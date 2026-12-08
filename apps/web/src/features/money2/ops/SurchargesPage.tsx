import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calculator, Flame, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ServiceLevel, type SurchargeEffect } from '@goturtle/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cairoToday, money, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, Input, Modal, PageHeader, Select, Switch, type Column } from '@/components/ui';
import { ChipGroup, Notice, RequirePermission, useBrandOptions, useZones } from '@/portals/ops/components/opsb';
import { Amount, Bp, egpToCents, Ltr, useZoneName } from '../ui';
import type { SurchargePolicyView, SurchargeRuleRow } from '../types';
import '../i18n';

type SimResult = {
  baseFeeCents: number; surchargeCents: number; cappedCents: number; heroBonusCents: number; totalWithoutCents: number; totalWithCents: number; enabled: boolean;
  lines: Array<{ ruleId: string; code: string; nameEn: string; nameAr: string; cents: number }>;
  rules: Array<{ id: string; code: string; nameEn: string; nameAr: string; matches: boolean; appliedCents: number }>;
};

export default function SurchargesPage() {
  return (
    <RequirePermission permission="finance.read">
      <Inner />
    </RequirePermission>
  );
}

function Inner() {
  const { t, pick } = useI18n();
  const { can } = useAuth();
  const zones = useZones();
  const zoneName = useZoneName();
  const q = useQuery({ queryKey: ['m2', 'surcharges'], queryFn: () => api<{ data: SurchargeRuleRow[]; policy: SurchargePolicyView }>('/surcharges/rules') });
  const [editing, setEditing] = useState<SurchargeRuleRow | 'new' | null>(null);
  const [removing, setRemoving] = useState<SurchargeRuleRow | null>(null);
  const qc = useQueryClient();
  const manage = can('pricing.manage');
  const remove = useMutation({
    mutationFn: (id: string) => api(`/surcharges/rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => { toast.success(t('m2.sur.deleted')); setRemoving(null); void qc.invalidateQueries({ queryKey: ['m2', 'surcharges'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = useMutation({
    mutationFn: (r: SurchargeRuleRow) => api(`/surcharges/rules/${r.id}`, { method: 'PATCH', body: { isActive: !r.isActive } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['m2', 'surcharges'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const policy = q.data?.policy;
  const when = (r: SurchargeRuleRow) => {
    const parts: string[] = [];
    if (r.dateFrom || r.dateTo) parts.push(`\u2066${r.dateFrom ?? '…'} → ${r.dateTo ?? '…'}\u2069`); // left-to-right even in Arabic
    if (r.weekdays?.length) parts.push(r.weekdays.map((d) => t(`m2.weekday.${d}`)).join('، '));
    if (r.hourFrom !== null && r.hourTo !== null) parts.push(`\u2066${String(r.hourFrom).padStart(2, '0')}:00–${String(r.hourTo).padStart(2, '0')}:00\u2069`);
    return parts.length ? parts.join(' · ') : t('m2.allDay');
  };
  const where = (r: SurchargeRuleRow) => {
    const parts: string[] = [];
    parts.push(r.zoneIds?.length ? r.zoneIds.map((id) => zoneName(zones.data?.find((z) => z.id === id))).join('، ') : t('m2.anyZone'));
    if (r.serviceLevels?.length) parts.push(r.serviceLevels.map((s) => t(`m2.service.${s}`)).join('، '));
    if (r.brandIds?.length) parts.push(`${t('m2.sur.brands')}: ${num(r.brandIds.length)}`);
    return parts.join(' · ');
  };
  const columns: Column<SurchargeRuleRow>[] = [
    {
      key: 'name', header: t('m2.code'), cell: (r) => (
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink-900 dark:text-white">{pick(r, 'name')}</p>
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-500"><Ltr className="font-mono">{r.code}</Ltr>{r.exclusive && <Badge tone="warning">{t('m2.sur.exclusive')}</Badge>}{r.minLoad !== null && <Badge tone="info">{t('m2.sur.busy', { n: num(r.minLoad) })}</Badge>}</p>
        </div>
      ),
    },
    { key: 'value', header: t('m2.sur.value'), cell: (r) => (r.effect === 'FLAT' ? <Amount cents={r.amountCents} className="font-semibold" /> : <Bp bp={r.bp} className="font-semibold" />) },
    { key: 'when', header: t('m2.sur.when'), hideBelow: 'md', cell: (r) => <span className="text-sm text-ink-600 dark:text-ink-300">{when(r)}</span> },
    { key: 'where', header: t('m2.sur.where'), hideBelow: 'lg', cell: (r) => <span className="line-clamp-2 text-sm text-ink-600 dark:text-ink-300">{where(r)}</span> },
    { key: 'priority', header: t('m2.sur.priority'), align: 'end', hideBelow: 'xl', cell: (r) => num(r.priority) },
    {
      key: 'active', header: t('m2.sur.active'), cell: (r) => (
        <div onClick={(e) => e.stopPropagation()}><Switch checked={r.isActive} disabled={!manage || toggle.isPending} onChange={() => toggle.mutate(r)} label={<span className="sr-only">{t('m2.sur.active')}</span>} /></div>
      ),
    },
    {
      key: 'actions', header: '', align: 'end', cell: (r) => manage ? (
        <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Pencil className="h-4 w-4" />} aria-label={t('m2.edit')} onClick={() => setEditing(r)} />
          <Button size="sm" variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} aria-label={t('m2.delete')} onClick={() => setRemoving(r)} />
        </div>
      ) : null,
    },
  ];
  return (
    <div>
      <PageHeader title={t('m2.sur.title')} subtitle={t('m2.sur.subtitle')} actions={manage ? <Button icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>{t('m2.sur.new')}</Button> : null} />
      {policy && !policy.enabled && (
        <Notice tone="warning" className="mb-4">{t('m2.disabledBanner')} <Link to="/ops/settings?tab=money2" className="font-semibold underline">{t('m2.openSettings')}</Link></Notice>
      )}
      {policy && (
        <p className="mb-3 text-sm text-ink-500">{t('m2.sur.policy', { stacking: t(`m2.sur.stacking.${policy.stacking}`), cap: policy.capCents ? money(policy.capCents) : policy.capBp ? `${num(policy.capBp / 100)}%` : t('m2.sur.noCap') })}</p>
      )}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[1fr_380px]">
        <div className="min-w-0">
          <DataTable
            columns={columns}
            rows={q.data?.data}
            rowKey={(r) => r.id}
            loading={q.isLoading}
            error={q.error}
            onRetry={() => q.refetch()}
            onRowClick={manage ? (r) => setEditing(r) : undefined}
            empty={<EmptyState icon={<Flame className="h-7 w-7" />} title={t('m2.sur.empty')} description={t('m2.sur.emptyHint')} />}
            mobileCard={(r) => (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2"><span className="truncate font-semibold">{pick(r, 'name')}</span>{r.effect === 'FLAT' ? <Amount cents={r.amountCents} className="font-semibold" /> : <Bp bp={r.bp} className="font-semibold" />}</div>
                <p className="text-xs text-ink-500"><Ltr className="font-mono">{r.code}</Ltr> · {when(r)}</p>
                <p className="text-xs text-ink-500">{where(r)}</p>
                <div className="flex items-center justify-between gap-2" onClick={(e) => e.stopPropagation()}>
                  <Switch checked={r.isActive} disabled={!manage} onChange={() => toggle.mutate(r)} label={t('m2.sur.active')} />
                  {manage && <Button size="sm" variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} aria-label={t('m2.delete')} onClick={() => setRemoving(r)} />}
                </div>
              </div>
            )}
          />
        </div>
        <Simulator />
      </div>
      {editing && <RuleModal rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} danger loading={remove.isPending} title={t('m2.delete')} description={removing ? t('m2.sur.deleteConfirm', { code: removing.code }) : ''} confirmLabel={t('m2.delete')} onConfirm={() => removing && remove.mutate(removing.id)} />
    </div>
  );
}

type Draft = {
  code: string; nameEn: string; nameAr: string; effect: SurchargeEffect; amount: string; pct: string; priority: string; exclusive: boolean; isActive: boolean;
  dateFrom: string; dateTo: string; weekdays: number[]; hourFrom: string; hourTo: string; zoneIds: string[]; serviceLevels: string[]; brandIds: string[]; minLoad: string; heroSharePct: string;
};

const toDraft = (r: SurchargeRuleRow | null): Draft => ({
  code: r?.code ?? '', nameEn: r?.nameEn ?? '', nameAr: r?.nameAr ?? '', effect: r?.effect ?? 'FLAT', amount: r ? String(r.amountCents / 100) : '', pct: r ? String(r.bp / 100) : '',
  priority: String(r?.priority ?? 0), exclusive: r?.exclusive ?? false, isActive: r?.isActive ?? true, dateFrom: r?.dateFrom ?? '', dateTo: r?.dateTo ?? '', weekdays: r?.weekdays ?? [],
  hourFrom: r?.hourFrom === null || r?.hourFrom === undefined ? '' : String(r.hourFrom), hourTo: r?.hourTo === null || r?.hourTo === undefined ? '' : String(r.hourTo),
  zoneIds: r?.zoneIds ?? [], serviceLevels: r?.serviceLevels ?? [], brandIds: r?.brandIds ?? [], minLoad: r?.minLoad === null || r?.minLoad === undefined ? '' : String(r.minLoad),
  heroSharePct: r?.heroShareBp === null || r?.heroShareBp === undefined ? '' : String(r.heroShareBp / 100),
});

const intOrNull = (v: string) => (v.trim() === '' ? null : Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

function RuleModal({ rule, onClose }: { rule: SurchargeRuleRow | null; onClose: () => void }) {
  const { t, pick } = useI18n();
  const zones = useZones();
  const brands = useBrandOptions();
  const qc = useQueryClient();
  const [d, setD] = useState<Draft>(() => toDraft(rule));
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((s) => ({ ...s, [k]: v }));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        code: d.code.trim().toUpperCase(), nameEn: d.nameEn.trim(), nameAr: d.nameAr.trim(), effect: d.effect,
        amountCents: d.effect === 'FLAT' ? egpToCents(d.amount) ?? 0 : 0, bp: d.effect === 'BP' ? Math.round(Number(d.pct || 0) * 100) : 0,
        priority: intOrNull(d.priority) ?? 0, exclusive: d.exclusive, isActive: d.isActive, dateFrom: d.dateFrom || null, dateTo: d.dateTo || null,
        weekdays: d.weekdays.length ? [...d.weekdays].sort() : null, hourFrom: intOrNull(d.hourFrom), hourTo: intOrNull(d.hourTo),
        zoneIds: d.zoneIds.length ? d.zoneIds : null, serviceLevels: d.serviceLevels.length ? d.serviceLevels : null, brandIds: d.brandIds.length ? d.brandIds : null,
        minLoad: intOrNull(d.minLoad), heroShareBp: d.heroSharePct.trim() === '' ? null : Math.round(Number(d.heroSharePct) * 100),
      };
      return rule ? api(`/surcharges/rules/${rule.id}`, { method: 'PATCH', body }) : api('/surcharges/rules', { method: 'POST', body });
    },
    onSuccess: () => { toast.success(rule ? t('m2.saved') : t('m2.sur.created')); void qc.invalidateQueries({ queryKey: ['m2', 'surcharges'] }); onClose(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ok = d.code.trim().length >= 2 && d.nameEn.trim().length >= 2 && d.nameAr.trim().length >= 2 && (d.effect === 'FLAT' ? (egpToCents(d.amount) ?? 0) > 0 : Number(d.pct) > 0);
  const hours = Array.from({ length: 25 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }));
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={rule ? `${t('m2.edit')} · ${rule.code}` : t('m2.sur.new')}
      footer={<><Button variant="outline" onClick={onClose}>{t('m2.cancel')}</Button><Button loading={save.isPending} disabled={!ok} onClick={() => save.mutate()}>{t('m2.save')}</Button></>}
    >
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('m2.code')} required>{(id) => <Input id={id} className="ltr font-mono uppercase" value={d.code} onChange={(e) => set('code', e.target.value.replace(/[^A-Za-z0-9_-]/g, ''))} maxLength={30} placeholder="WHITE-FRIDAY" />}</Field>
          <Field label={t('m2.sur.nameEn')} required>{(id) => <Input id={id} dir="ltr" value={d.nameEn} onChange={(e) => set('nameEn', e.target.value)} maxLength={120} />}</Field>
          <Field label={t('m2.sur.nameAr')} required>{(id) => <Input id={id} dir="rtl" value={d.nameAr} onChange={(e) => set('nameAr', e.target.value)} maxLength={120} />}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label={t('m2.sur.value')}>{(id) => <Select id={id} value={d.effect} onChange={(e) => set('effect', e.target.value as SurchargeEffect)} options={(['FLAT', 'BP'] as const).map((v) => ({ value: v, label: t(`m2.sur.effect.${v}`) }))} />}</Field>
          {d.effect === 'FLAT'
            ? <Field label={t('m2.amount')} required>{(id) => <Input id={id} inputMode="decimal" className="ltr" value={d.amount} onChange={(e) => set('amount', e.target.value)} trailing={<span className="text-xs font-semibold">{t('m2.egp')}</span>} />}</Field>
            : <Field label="%" required>{(id) => <Input id={id} inputMode="decimal" className="ltr" value={d.pct} onChange={(e) => set('pct', e.target.value)} trailing={<span className="text-xs font-semibold">%</span>} />}</Field>}
          <Field label={t('m2.sur.priority')}>{(id) => <Input id={id} inputMode="numeric" className="ltr" value={d.priority} onChange={(e) => set('priority', e.target.value.replace(/\D/g, ''))} />}</Field>
        </div>
        <section className="space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('m2.sur.when')}</h3>
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label={t('m2.sur.from')}>{(id) => <Input id={id} type="date" className="ltr" value={d.dateFrom} onChange={(e) => set('dateFrom', e.target.value)} />}</Field>
            <Field label={t('m2.sur.to')}>{(id) => <Input id={id} type="date" className="ltr" value={d.dateTo} onChange={(e) => set('dateTo', e.target.value)} />}</Field>
            <Field label={t('m2.sur.hourFrom')}>{(id) => <Select id={id} value={d.hourFrom} onChange={(e) => set('hourFrom', e.target.value)} placeholder={t('m2.allDay')} options={hours.slice(0, 24)} />}</Field>
            <Field label={t('m2.sur.hourTo')}>{(id) => <Select id={id} value={d.hourTo} onChange={(e) => set('hourTo', e.target.value)} placeholder={t('m2.allDay')} options={hours.slice(1)} />}</Field>
          </div>
          <div>
            <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('m2.sur.weekdays')}</p>
            <ChipGroup ariaLabel={t('m2.sur.weekdays')} value={d.weekdays} onChange={(v) => set('weekdays', v)} options={[0, 1, 2, 3, 4, 5, 6].map((w) => ({ value: w, label: t(`m2.weekday.${w}`) }))} />
          </div>
          <Field label={t('m2.sur.minLoad')}>{(id) => <Input id={id} inputMode="numeric" className="ltr sm:max-w-[200px]" value={d.minLoad} onChange={(e) => set('minLoad', e.target.value.replace(/\D/g, ''))} placeholder="—" />}</Field>
        </section>
        <section className="space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('m2.sur.where')}</h3>
          <div>
            <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('m2.sur.zones')} <span className="text-xs font-normal text-ink-400">({t('m2.anyZone')} = —)</span></p>
            <ChipGroup ariaLabel={t('m2.sur.zones')} value={d.zoneIds} onChange={(v) => set('zoneIds', v)} options={(zones.data ?? []).map((z) => ({ value: z.id, label: pick(z, 'name') }))} />
          </div>
          <div>
            <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('m2.sur.levels')}</p>
            <ChipGroup ariaLabel={t('m2.sur.levels')} value={d.serviceLevels} onChange={(v) => set('serviceLevels', v)} options={Object.values(ServiceLevel).map((s) => ({ value: s, label: t(`m2.service.${s}`) }))} />
          </div>
          {(brands.data ?? []).length > 0 && (
            <div>
              <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('m2.sur.brands')}</p>
              <div className="max-h-32 overflow-y-auto"><ChipGroup ariaLabel={t('m2.sur.brands')} value={d.brandIds} onChange={(v) => set('brandIds', v)} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} /></div>
            </div>
          )}
        </section>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('m2.sur.heroShare')} hint={t('m2.sur.heroShareHint')}>{(id) => <Input id={id} inputMode="decimal" className="ltr" value={d.heroSharePct} onChange={(e) => set('heroSharePct', e.target.value)} trailing={<span className="text-xs font-semibold">%</span>} />}</Field>
          <div className="space-y-3 pt-1">
            <Checkbox checked={d.exclusive} onChange={(e) => set('exclusive', e.target.checked)} label={<span>{t('m2.sur.exclusive')} <span className="block text-xs text-ink-500">{t('m2.sur.exclusiveHint')}</span></span>} />
            <Checkbox checked={d.isActive} onChange={(e) => set('isActive', e.target.checked)} label={t('m2.sur.active')} />
          </div>
        </div>
      </div>
    </Modal>
  );
}

function Simulator() {
  const { t, pick } = useI18n();
  const zones = useZones();
  const brands = useBrandOptions();
  const [s, setS] = useState({ zoneId: '', brandId: '', serviceLevel: 'STANDARD', date: cairoToday(), hour: String(Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Cairo' }).format(new Date()))), load: '', includeInactive: false });
  const run = useMutation({
    mutationFn: () => api<SimResult>('/surcharges/simulate', {
      method: 'POST',
      body: { zoneId: s.zoneId, brandId: s.brandId || undefined, serviceLevel: s.serviceLevel, date: s.date, hour: Number(s.hour), load: s.load ? Number(s.load) : undefined, includeInactive: s.includeInactive },
    }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const r = run.data;
  return (
    <Card className="h-fit">
      <CardHeader title={<span className="inline-flex items-center gap-2"><Calculator className="h-5 w-5 text-turtle-600" />{t('m2.sur.simulate')}</span>} subtitle={t('m2.sur.simulateHint')} />
      <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
        <Field label={t('m2.zone')} required>{(id) => <Select id={id} value={s.zoneId} onChange={(e) => setS((v) => ({ ...v, zoneId: e.target.value }))} placeholder={t('m2.slot.pickZone')} options={(zones.data ?? []).map((z) => ({ value: z.id, label: pick(z, 'name') }))} />}</Field>
        <Field label={t('m2.brand')}>{(id) => <Select id={id} value={s.brandId} onChange={(e) => setS((v) => ({ ...v, brandId: e.target.value }))} placeholder={t('m2.anyBrand')} options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))} />}</Field>
        <Field label={t('m2.sur.levels')}>{(id) => <Select id={id} value={s.serviceLevel} onChange={(e) => setS((v) => ({ ...v, serviceLevel: e.target.value }))} options={Object.values(ServiceLevel).map((x) => ({ value: x, label: t(`m2.service.${x}`) }))} />}</Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('m2.date')}>{(id) => <Input id={id} type="date" className="ltr" value={s.date} onChange={(e) => setS((v) => ({ ...v, date: e.target.value }))} />}</Field>
          <Field label={t('m2.sur.hour')}>{(id) => <Select id={id} value={s.hour} onChange={(e) => setS((v) => ({ ...v, hour: e.target.value }))} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))} />}</Field>
        </div>
        <Field label={t('m2.sur.load')}>{(id) => <Input id={id} inputMode="numeric" className="ltr" value={s.load} onChange={(e) => setS((v) => ({ ...v, load: e.target.value.replace(/\D/g, '') }))} placeholder="—" />}</Field>
        <Checkbox checked={s.includeInactive} onChange={(e) => setS((v) => ({ ...v, includeInactive: e.target.checked }))} label={t('m2.sur.includeInactive')} />
      </div>
      <Button block className="mt-4" icon={<Calculator className="h-4 w-4" />} loading={run.isPending} disabled={!s.zoneId} onClick={() => run.mutate()}>{t('m2.sur.run')}</Button>
      {r && (
        <div className="mt-4 space-y-2 rounded-2xl bg-ink-50 p-4 text-sm dark:bg-ink-800/60">
          <div className="flex justify-between gap-2"><span>{t('m2.sur.baseFee')}</span><Amount cents={r.baseFeeCents} /></div>
          {r.lines.length === 0 ? <p className="text-ink-500">{t('m2.sur.noneApply')}</p> : r.lines.map((l) => (
            <div key={l.ruleId} className="flex justify-between gap-2 text-sand-800 dark:text-sand-300"><span className="truncate">+ {pick(l, 'name')}</span><Amount cents={l.cents} /></div>
          ))}
          {r.cappedCents > 0 && <p className="text-xs text-ink-500">{t('m2.sur.capped', { amount: money(r.cappedCents) })}</p>}
          <div className="flex justify-between gap-2 border-t border-ink-200 pt-2 font-semibold dark:border-ink-700"><span>{t('m2.sur.total')}</span><span><span className="me-2 text-xs font-normal text-ink-400 line-through"><Amount cents={r.totalWithoutCents} /></span><Amount cents={r.totalWithCents} /></span></div>
          {r.heroBonusCents > 0 && <div className="flex justify-between gap-2 text-xs text-turtle-700 dark:text-turtle-300"><span>{t('m2.sur.heroShare')}</span><Amount cents={r.heroBonusCents} /></div>}
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {r.rules.map((x) => <li key={x.id}><Badge tone={x.appliedCents > 0 ? 'success' : x.matches ? 'warning' : 'neutral'}>{x.code}</Badge></li>)}
          </ul>
        </div>
      )}
    </Card>
  );
}
