import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { ago } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Field, Input, Select, Switch } from '@/components/ui';
import { egpToCents } from '../ui';
import '../i18n';

type ItemCode = { key: string; codeType: 'EGS' | 'GS1'; code: string; description: string; unitType: string };
export interface Money2Settings {
  cashoutEnabled: boolean; cashoutMode: 'INSTANT' | 'BATCH'; cashoutProvider: 'manual' | 'console'; cashoutMinCents: number; cashoutFeeFlatCents: number; cashoutFeeBp: number;
  cashoutDailyLimitCents: number; cashoutHoldHours: number;
  advanceEnabled: boolean; advanceMultiplierPct: number; advanceMaxCents: number; advanceMinCents: number; advanceLookbackDays: number; advanceMinTenureDays: number;
  advanceMinDeliveries: number; advanceRepaymentPct: number;
  surchargesEnabled: boolean; surchargeStacking: 'STACK' | 'HIGHEST' | 'FIRST'; surchargeCapCents: number; surchargeCapBp: number; surchargeHeroShareBp: number;
  slotsEnabled: boolean; slotDaysAhead: number; slotCutoffMinutes: number; slotCustomerMaxChanges: number; slotCustomerPaidSlots: boolean; slotGraceMinutes: number;
  etaEnabled: boolean; etaAutoIssue: boolean; etaIssuerTaxId: string; etaIssuerName: string; etaActivityCode: string; etaBranchId: string; etaBranchGovernate: string;
  etaBranchCity: string; etaBranchStreet: string; etaBranchBuilding: string; etaDocumentVersion: '1.0' | '0.9'; etaItemCodes: ItemCode[];
  paymobMode: 'test' | 'live'; paymobReconEnabled: boolean;
}
type K = keyof Money2Settings;
type Row = { key: string; value: Money2Settings; defaults: Money2Settings; updatedAt: string | null; updatedBy: { id: string; name: string } | null };

const MONEY: K[] = ['cashoutMinCents', 'cashoutFeeFlatCents', 'cashoutDailyLimitCents', 'advanceMaxCents', 'advanceMinCents', 'surchargeCapCents'];
const BP: K[] = ['cashoutFeeBp', 'surchargeCapBp', 'surchargeHeroShareBp'];
const LINE_KEYS = ['shipping', 'cod', 'return', 'surcharge', 'slot', 'weight', 'other'];

/** Text drafts for money (EGP) and basis-point (%) fields so typing "12." keeps working. */
const draftsOf = (v: Money2Settings) => Object.fromEntries([...MONEY.map((k) => [k, String((v[k] as number) / 100)]), ...BP.map((k) => [k, String((v[k] as number) / 100)])]) as Record<string, string>;

/** Ops settings → Money (v1.2): cash-outs, advances, surcharges, delivery windows, ETA, Paymob mode. */
export function Money2SettingsForm({ row }: { row: Row }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [v, setV] = useState<Money2Settings>(row.value);
  const [drafts, setDrafts] = useState(() => draftsOf(row.value));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const reset = (from: Money2Settings) => { setV(from); setDrafts(draftsOf(from)); setErrors({}); };
  useEffect(() => reset(row.value), [row.value]);
  const current: Money2Settings = {
    ...v,
    ...Object.fromEntries(MONEY.map((k) => [k, egpToCents(drafts[k]) ?? -1])),
    ...Object.fromEntries(BP.map((k) => [k, drafts[k].trim() === '' ? -1 : Math.round(Number(drafts[k]) * 100)])),
  };
  const dirty = JSON.stringify(current) !== JSON.stringify(row.value);
  const save = useMutation({
    mutationFn: (patch: Partial<Money2Settings>) => api('/settings/money2', { method: 'PUT', body: { value: patch } }),
    onSuccess: () => { toast.success(t('m2.set.saved')); setErrors({}); void qc.invalidateQueries({ queryKey: ['settings'] }); void qc.invalidateQueries({ queryKey: ['m2'] }); },
    onError: (e) => {
      if (e instanceof ApiError) {
        const list = (e.details as { errors?: Array<{ field: string; message: string }> } | undefined)?.errors ?? [];
        setErrors(Object.fromEntries(list.map((x) => [x.field.replace(/^value\./, ''), x.message])));
      }
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const e: Record<string, string> = {};
    for (const k of [...MONEY, ...BP]) if (!Number.isFinite(current[k] as number) || (current[k] as number) < 0) e[k] = t('m2.set.invalid');
    setErrors(e);
    if (Object.keys(e).length) return;
    const patch: Partial<Money2Settings> = {};
    for (const k of Object.keys(current) as K[]) if (JSON.stringify(current[k]) !== JSON.stringify(row.value[k])) (patch as Record<string, unknown>)[k] = current[k];
    save.mutate(patch);
  };
  const set = <T extends K>(k: T, val: Money2Settings[T]) => setV((s) => ({ ...s, [k]: val }));
  const label = (k: string) => t(`m2.set.f.${k}`);

  const bool = (k: K) => (
    <div className="flex min-h-10 items-center">
      <Switch checked={v[k] as boolean} onChange={(on) => set(k, on as never)} label={label(k)} />
    </div>
  );
  const int = (k: K, suffix: ReactNode) => (
    <Field label={label(k)} error={errors[k]}>
      {(id) => <Input id={id} inputMode="numeric" className="ltr" value={String(v[k])} onChange={(e) => set(k, Number(e.target.value.replace(/\D/g, '') || 0) as never)} trailing={<span className="text-xs font-semibold">{suffix}</span>} />}
    </Field>
  );
  const egp = (k: K) => (
    <Field label={label(k)} error={errors[k]}>
      {(id) => <Input id={id} inputMode="decimal" className="ltr" value={drafts[k]} onChange={(e) => setDrafts((s) => ({ ...s, [k]: e.target.value }))} trailing={<span className="text-xs font-semibold">{t('m2.egp')}</span>} />}
    </Field>
  );
  const pctField = (k: K) => (
    <Field label={label(k)} error={errors[k]}>
      {(id) => <Input id={id} inputMode="decimal" className="ltr" value={drafts[k]} onChange={(e) => setDrafts((s) => ({ ...s, [k]: e.target.value }))} trailing={<span className="text-xs font-semibold">%</span>} />}
    </Field>
  );
  const text = (k: K, ltr = false, placeholder?: string) => (
    <Field label={k.startsWith('etaIssuer') || ['etaActivityCode', 'etaBranchCity', 'etaBranchStreet', 'etaBranchBuilding'].includes(k) ? t(`m2.eta.f.${k}`) : label(k)} error={errors[k]}>
      {(id) => <Input id={id} dir={ltr ? 'ltr' : 'auto'} value={v[k] as string} placeholder={placeholder} onChange={(e) => set(k, e.target.value as never)} maxLength={200} />}
    </Field>
  );
  const select = (k: K, options: Array<{ value: string; label: string }>) => (
    <Field label={label(k)} error={errors[k]}>
      {(id) => <Select id={id} value={v[k] as string} onChange={(e) => set(k, e.target.value as never)} options={options} />}
    </Field>
  );
  const section = (title: string, children: ReactNode) => (
    <section className="space-y-4">
      <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{title}</h3>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
  const setCode = (i: number, patch: Partial<ItemCode>) => set('etaItemCodes', v.etaItemCodes.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  return (
    <Card>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('ops.settings.group.money2')}</h2>
          <p className="text-sm text-ink-500">{t('ops.settings.desc.money2')}</p>
        </div>
        <span className="text-xs text-ink-400">{row.updatedAt ? ago(row.updatedAt) : ''}{row.updatedBy ? ` · ${row.updatedBy.name}` : ''}</span>
      </div>
      <div className="space-y-8">
        {section(t('m2.set.cashouts'), <>
          {bool('cashoutEnabled')}
          {select('cashoutMode', (['BATCH', 'INSTANT'] as const).map((m) => ({ value: m, label: t(`m2.set.f.cashoutMode.${m}`) })))}
          {select('cashoutProvider', [{ value: 'manual', label: t('m2.set.provider.manual') }, { value: 'console', label: t('m2.set.provider.console') }])}
          {egp('cashoutMinCents')}
          {egp('cashoutFeeFlatCents')}
          {pctField('cashoutFeeBp')}
          {egp('cashoutDailyLimitCents')}
          {int('cashoutHoldHours', t('m2.set.hours'))}
        </>)}
        {section(t('m2.set.advances'), <>
          {bool('advanceEnabled')}
          {int('advanceMultiplierPct', '%')}
          {int('advanceLookbackDays', t('m2.set.days'))}
          {egp('advanceMaxCents')}
          {egp('advanceMinCents')}
          {int('advanceRepaymentPct', '%')}
          {int('advanceMinTenureDays', t('m2.set.days'))}
          {int('advanceMinDeliveries', '#')}
        </>)}
        {section(t('m2.set.surcharges'), <>
          {bool('surchargesEnabled')}
          {select('surchargeStacking', (['STACK', 'HIGHEST', 'FIRST'] as const).map((m) => ({ value: m, label: t(`m2.sur.stacking.${m}`) })))}
          {egp('surchargeCapCents')}
          {pctField('surchargeCapBp')}
          {pctField('surchargeHeroShareBp')}
        </>)}
        {section(t('m2.set.slots'), <>
          {bool('slotsEnabled')}
          {bool('slotCustomerPaidSlots')}
          {int('slotDaysAhead', t('m2.set.days'))}
          {int('slotCutoffMinutes', t('m2.set.minutes'))}
          {int('slotCustomerMaxChanges', '#')}
          {int('slotGraceMinutes', t('m2.set.minutes'))}
        </>)}
        {section(t('m2.set.eta'), <>
          {bool('etaEnabled')}
          {bool('etaAutoIssue')}
          {text('etaIssuerTaxId', true, '123456789')}
          {text('etaIssuerName')}
          {text('etaActivityCode', true, '4923')}
          {text('etaBranchId', true)}
          {text('etaBranchGovernate')}
          {text('etaBranchCity')}
          {text('etaBranchStreet')}
          {text('etaBranchBuilding', true)}
          {select('etaDocumentVersion', [{ value: '1.0', label: '1.0' }, { value: '0.9', label: '0.9' }])}
        </>)}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium text-ink-700 dark:text-ink-200">{t('m2.set.itemCodes')}</p>
              <p className="text-xs text-ink-500">{t('m2.set.itemCodesHint')}</p>
            </div>
            <Button size="sm" variant="outline" icon={<Plus className="h-4 w-4" />} disabled={v.etaItemCodes.length >= 20} onClick={() => set('etaItemCodes', [...v.etaItemCodes, { key: LINE_KEYS.find((k) => !v.etaItemCodes.some((c) => c.key === k)) ?? 'other', codeType: 'EGS', code: '', description: '', unitType: 'EA' }])}>{t('m2.set.addCode')}</Button>
          </div>
          {errors.etaItemCodes && <p className="text-xs font-medium text-red-600">{errors.etaItemCodes}</p>}
          {v.etaItemCodes.map((c, i) => (
            <div key={i} className="grid gap-2 rounded-xl border border-ink-100 p-3 dark:border-ink-800 sm:grid-cols-[120px_90px_1fr_1fr_70px_auto] sm:items-end">
              <Field label={t('m2.set.code.key')}>{(id) => <Select id={id} value={c.key} onChange={(e) => setCode(i, { key: e.target.value })} options={LINE_KEYS.map((k) => ({ value: k, label: k }))} />}</Field>
              <Field label={t('m2.set.code.codeType')}>{(id) => <Select id={id} value={c.codeType} onChange={(e) => setCode(i, { codeType: e.target.value as ItemCode['codeType'] })} options={[{ value: 'EGS', label: 'EGS' }, { value: 'GS1', label: 'GS1' }]} />}</Field>
              <Field label={t('m2.set.code.code')}>{(id) => <Input id={id} dir="ltr" className="font-mono" value={c.code} onChange={(e) => setCode(i, { code: e.target.value })} maxLength={60} placeholder="EG-123456789-1001" />}</Field>
              <Field label={t('m2.set.code.description')}>{(id) => <Input id={id} value={c.description} onChange={(e) => setCode(i, { description: e.target.value })} maxLength={200} />}</Field>
              <Field label={t('m2.set.code.unitType')}>{(id) => <Input id={id} dir="ltr" value={c.unitType} onChange={(e) => setCode(i, { unitType: e.target.value.toUpperCase() })} maxLength={5} />}</Field>
              <Button variant="ghost" className="text-red-600" icon={<Trash2 className="h-4 w-4" />} aria-label={t('m2.delete')} onClick={() => set('etaItemCodes', v.etaItemCodes.filter((_, j) => j !== i))} />
            </div>
          ))}
        </section>
        {section(t('m2.set.gateway'), <>
          {select('paymobMode', [{ value: 'test', label: t('m2.gw.mode.test') }, { value: 'live', label: t('m2.gw.mode.live') }])}
          {bool('paymobReconEnabled')}
        </>)}
        {v.paymobMode === 'live' && row.value.paymobMode !== 'live' && (
          <p className="flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"><TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />{t('m2.set.liveWarn')}</p>
        )}
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
        <Button variant="ghost" size="sm" onClick={() => reset(row.defaults)}>{t('ops.settings.defaults')}</Button>
        <div className="flex items-center gap-2">
          {dirty && <Badge tone="warning" dot>{t('ops.settings.unsaved')}</Badge>}
          <Button variant="outline" disabled={!dirty} onClick={() => reset(row.value)}>{t('ops.settings.reset')}</Button>
          <Button loading={save.isPending} disabled={!dirty} onClick={submit}>{t('m2.save')}</Button>
        </div>
      </div>
    </Card>
  );
}
