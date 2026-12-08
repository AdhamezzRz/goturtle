import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeftRight, MapPin } from 'lucide-react';
import { PricingTier } from '@goturtle/shared';
import { api, ApiError } from '@/lib/api';
import { ago, num, parseEgp } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Field, Input, Select, Switch } from '@/components/ui';
import { Code, localName, useMetros } from '../ui';
import type { ExpansionSettings, Lane } from '../types';
import '../i18n';
import '@/features/money/i18n';

type Row = { key: string; value: ExpansionSettings; defaults: ExpansionSettings; updatedAt: string | null; updatedBy: { id: string; name: string } | null };
const MONEY = ['storagePerUnitDayCents', 'pickPackPerOrderCents', 'pickPackPerItemCents', 'inboundPerUnitCents'] as const;
const FLAGS = ['enforceIntercityTransfer', 'lowStockPush'] as const;
type MoneyKey = (typeof MONEY)[number];
const toInputs = (v: ExpansionSettings) => Object.fromEntries(MONEY.map((k) => [k, String(v[k] / 100)])) as Record<MoneyKey, string>;

/** Ops settings → Expansion: fulfilment fees, transfer rule, cities (metros) and intercity lanes. */
export function ExpansionSettingsForm({ row }: { row: Row }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [money, setMoney] = useState(() => toInputs(row.value));
  const [flags, setFlags] = useState(() => ({ enforceIntercityTransfer: row.value.enforceIntercityTransfer, lowStockPush: row.value.lowStockPush }));
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const reset = (from: ExpansionSettings) => { setMoney(toInputs(from)); setFlags({ enforceIntercityTransfer: from.enforceIntercityTransfer, lowStockPush: from.lowStockPush }); setErrors({}); };
  useEffect(() => reset(row.value), [row.value]);
  const current: ExpansionSettings = { ...row.value, ...flags, ...Object.fromEntries(MONEY.map((k) => [k, parseEgp(money[k]) ?? -1])) };
  const dirty = [...MONEY, ...FLAGS].some((k) => current[k] !== row.value[k]);
  const save = useMutation({
    mutationFn: (patch: Partial<ExpansionSettings>) => api('/settings/expansion', { method: 'PUT', body: { value: patch } }),
    onSuccess: () => { toast.success(t('exp.set.saved')); setErrors({}); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['fulfillment'] }); },
    onError: (e) => {
      if (e instanceof ApiError) {
        const list = (e.details as { errors?: Array<{ field: string; message: string }> } | undefined)?.errors ?? [];
        setErrors(Object.fromEntries(list.map((x) => [x.field, x.message])));
      }
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const e: Record<string, string> = {};
    for (const k of MONEY) if (current[k] < 0) e[k] = t('exp.set.invalid');
    setErrors(e);
    if (Object.keys(e).length) return;
    const patch: Partial<ExpansionSettings> = {};
    for (const k of [...MONEY, ...FLAGS]) if (current[k] !== row.value[k]) (patch as Record<string, unknown>)[k] = current[k];
    save.mutate(patch);
  };
  return (
    <div className="space-y-5">
      <Card>
        <div className="mb-5 flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('exp.set.title')}</h2>
            <p className="text-sm text-ink-500">{t('exp.set.desc')}</p>
          </div>
          {row.updatedAt && <span className="text-xs text-ink-400">{ago(row.updatedAt)}{row.updatedBy ? ` · ${row.updatedBy.name}` : ''}</span>}
        </div>
        <div className="space-y-8">
          <section className="space-y-4">
            <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('exp.set.fees')}</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              {MONEY.map((k) => (
                <Field key={k} label={t(`exp.set.f.${k}`)} error={errors[k]}>
                  {(id) => <Input id={id} inputMode="decimal" className="ltr" value={money[k]} onChange={(e) => setMoney((s) => ({ ...s, [k]: e.target.value }))} trailing={<span className="text-xs font-semibold">{t('money.egp')}</span>} />}
                </Field>
              ))}
            </div>
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('exp.set.rules')}</h3>
            {FLAGS.map((k) => <Switch key={k} checked={flags[k]} onChange={(val) => setFlags((s) => ({ ...s, [k]: val }))} label={t(`exp.set.f.${k}`)} />)}
          </section>
        </div>
        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
          <Button variant="ghost" size="sm" onClick={() => reset(row.defaults)}>{t('ops.settings.defaults')}</Button>
          <div className="flex items-center gap-2">
            {dirty && <Badge tone="warning" dot>{t('ops.settings.unsaved')}</Badge>}
            <Button variant="outline" disabled={!dirty} onClick={() => reset(row.value)}>{t('ops.settings.reset')}</Button>
            <Button loading={save.isPending} disabled={!dirty} onClick={submit}>{t('action.save')}</Button>
          </div>
        </div>
      </Card>
      <CitiesCard />
    </div>
  );
}

function CitiesCard() {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const metros = useMetros();
  const lanes = useQuery({ queryKey: ['linehaul', 'lanes'], queryFn: () => api<Lane[]>('/linehaul/lanes') });
  const hasAlexandria = (metros.data ?? []).some((m) => m.code === 'ALX');
  const open = useMutation({
    mutationFn: () => api<{ created: string[] }>('/linehaul/network/alexandria', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      toast.success(r.created.length ? t('exp.set.alexandriaDone', { n: num(r.created.length) }) : t('exp.set.alexandriaNothing'));
      void qc.invalidateQueries({ queryKey: ['linehaul'] });
      void qc.invalidateQueries({ queryKey: ['network'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('exp.set.cities')}</h2>
          <p className="text-sm text-ink-500">{t('exp.set.citiesHint')}</p>
        </div>
        {!hasAlexandria && !metros.isLoading && <Button icon={<MapPin className="h-4 w-4" />} loading={open.isPending} onClick={() => open.mutate()}>{t('exp.set.openAlexandria')}</Button>}
      </div>
      {!metros.data?.length && !metros.isLoading ? <p className="text-sm text-ink-500">{t('exp.set.noMetros')}</p> : (
        <div className="grid gap-3 sm:grid-cols-2">
          {(metros.data ?? []).map((m) => (
            <div key={m.id} className="rounded-xl border border-ink-100 p-3 dark:border-ink-800">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold">{localName(locale, m.nameEn, m.nameAr)} <Code className="ms-1 text-xs text-ink-500">{m.code}</Code></p>
                <Badge>{t('exp.set.hubs', { n: num(m.hubs.length) })}</Badge>
              </div>
              <p className="mt-1 text-xs text-ink-500">{m.cities.map((c) => localName(locale, c.nameEn, c.nameAr)).join(' · ')}</p>
              {m.gatewayHub && <p className="mt-1 text-xs text-ink-500">{t('exp.set.gateway')}: <Code className="text-xs">{m.gatewayHub.code}</Code></p>}
            </div>
          ))}
        </div>
      )}
      {!!lanes.data?.length && (
        <div className="mt-5 space-y-2">
          <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('exp.set.lanes')}</h3>
          {lanes.data.map((l) => <LaneRow key={l.id} lane={l} />)}
        </div>
      )}
    </Card>
  );
}

function LaneRow({ lane }: { lane: Lane }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const [f, setF] = useState({ tier: lane.tier, promiseHours: String(lane.promiseHours), cutoffHour: String(lane.cutoffHour), isActive: lane.isActive });
  useEffect(() => setF({ tier: lane.tier, promiseHours: String(lane.promiseHours), cutoffHour: String(lane.cutoffHour), isActive: lane.isActive }), [lane]);
  const dirty = f.tier !== lane.tier || Number(f.promiseHours) !== lane.promiseHours || Number(f.cutoffHour) !== lane.cutoffHour || f.isActive !== lane.isActive;
  const valid = Number(f.promiseHours) >= 6 && Number(f.promiseHours) <= 240 && f.cutoffHour !== '' && Number(f.cutoffHour) <= 23;
  const save = useMutation({
    mutationFn: () => api(`/linehaul/lanes/${lane.id}`, { method: 'PATCH', body: { tier: f.tier, promiseHours: Number(f.promiseHours), cutoffHour: Number(f.cutoffHour), isActive: f.isActive } }),
    onSuccess: () => { toast.success(t('exp.set.laneSaved')); void qc.invalidateQueries({ queryKey: ['linehaul', 'lanes'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const name = (m: Lane['origin']) => (m ? localName(locale, m.nameEn, m.nameAr) : '—');
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-ink-100 p-3 dark:border-ink-800 lg:flex-row lg:items-end">
      <div className="flex min-w-0 flex-1 items-center gap-2 font-medium">
        <span className="truncate">{name(lane.origin)}</span><ArrowLeftRight className="h-4 w-4 shrink-0 text-ink-400" /><span className="truncate">{name(lane.dest)}</span>
      </div>
      <div className="grid grid-cols-3 gap-2 lg:flex lg:items-end">
        <Field label={t('exp.set.tier')} className="lg:w-24">{(id) => <Select id={id} value={f.tier} onChange={(e) => setF({ ...f, tier: e.target.value })} options={Object.keys(PricingTier).map((k) => ({ value: k, label: k }))} />}</Field>
        <Field label={t('exp.set.promise')} className="lg:w-28">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.promiseHours} onChange={(e) => setF({ ...f, promiseHours: e.target.value.replace(/\D/g, '') })} />}</Field>
        <Field label={t('exp.set.cutoff')} className="lg:w-24">{(id) => <Input id={id} className="ltr" inputMode="numeric" value={f.cutoffHour} onChange={(e) => setF({ ...f, cutoffHour: e.target.value.replace(/\D/g, '').slice(0, 2) })} trailing={<span className="text-xs">:00</span>} />}</Field>
      </div>
      <div className="flex items-center justify-between gap-3 lg:justify-end">
        <Switch checked={f.isActive} onChange={(v) => setF({ ...f, isActive: v })} label={t('exp.set.laneActive')} />
        <Button size="sm" disabled={!dirty || !valid} loading={save.isPending} onClick={() => save.mutate()}>{t('action.save')}</Button>
      </div>
    </div>
  );
}
