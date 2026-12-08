import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { ago, parseEgp } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Field, Input, Select, Switch } from '@/components/ui';
import type { GrowthSettings } from '../api';
import '../i18n';

type Row = { key: string; value: GrowthSettings; defaults: GrowthSettings; updatedAt: string | null; updatedBy: { id: string; name: string } | null };
type Errors = Partial<Record<keyof GrowthSettings, string>>;

const MONEY = ['heroReferralBonusCents', 'brandReferralBonusCents'] as const;
const INTS: Array<{ k: keyof GrowthSettings; min: number; max: number }> = [
  { k: 'maxDocumentMb', min: 1, max: 8 },
  { k: 'trainingPassMarkPct', min: 1, max: 100 },
  { k: 'trainingQuestionsPerAttempt', min: 1, max: 50 },
  { k: 'heroReferralDeliveries', min: 1, max: 10_000 },
  { k: 'brandReferralOrders', min: 1, max: 100_000 },
];

const toEgp = (v: GrowthSettings) => Object.fromEntries(MONEY.map((k) => [k, String(v[k] / 100)])) as Record<(typeof MONEY)[number], string>;

/** Ops settings → Growth group (public signup, recruitment, calculator, training, referrals). */
export function GrowthSettingsForm({ row }: { row: Row }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [v, setV] = useState<GrowthSettings>(row.value);
  const [egp, setEgp] = useState(() => toEgp(row.value));
  const [errors, setErrors] = useState<Errors>({});
  const reset = (from: GrowthSettings) => { setV(from); setEgp(toEgp(from)); setErrors({}); };
  useEffect(() => reset(row.value), [row.value]);
  const plans = useQuery({ queryKey: ['growth', 'plans'], queryFn: () => api<Array<{ id: string; name: string; isDefault: boolean }>>('/pricing/plans'), staleTime: 5 * 60_000, retry: false });
  const current: GrowthSettings = { ...v, ...Object.fromEntries(MONEY.map((k) => [k, parseEgp(egp[k]) ?? -1])) };
  const dirty = JSON.stringify(current) !== JSON.stringify(row.value);
  const save = useMutation({
    mutationFn: (patch: Partial<GrowthSettings>) => api('/settings/growth', { method: 'PUT', body: { value: patch } }),
    onSuccess: () => { toast.success(t('growth.set.saved')); setErrors({}); void qc.invalidateQueries({ queryKey: ['settings'] }); },
    onError: (e) => {
      if (e instanceof ApiError) {
        const list = (e.details as { errors?: Array<{ field: string; message: string }> } | undefined)?.errors ?? [];
        setErrors(Object.fromEntries(list.map((x) => [x.field, x.message])));
      }
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const e: Errors = {};
    for (const k of MONEY) if (current[k] < 0) e[k] = t('growth.set.invalid');
    for (const { k, min, max } of INTS) {
      const n = current[k] as number;
      if (!Number.isInteger(n) || n < min || n > max) e[k] = t('growth.set.range', { min, max });
    }
    setErrors(e);
    if (Object.keys(e).length) return;
    const patch: Partial<GrowthSettings> = {};
    for (const k of Object.keys(current) as Array<keyof GrowthSettings>) {
      if (JSON.stringify(current[k]) !== JSON.stringify(row.value[k])) (patch as Record<string, unknown>)[k] = current[k];
    }
    save.mutate(patch);
  };
  const toggle = (k: keyof GrowthSettings, hint?: string) => (
    <div className="flex items-start justify-between gap-4 rounded-xl border border-ink-100 p-3 dark:border-ink-800">
      <div className="min-w-0">
        <p className="text-sm font-medium text-ink-800 dark:text-ink-100">{t(`growth.set.f.${k}`)}</p>
        {hint && <p className="mt-0.5 text-xs text-ink-500">{hint}</p>}
      </div>
      <Switch checked={!!v[k]} onChange={(val) => setV((s) => ({ ...s, [k]: val }))} label={<span className="sr-only">{t(`growth.set.f.${k}`)}</span>} />
    </div>
  );
  const int = (k: keyof GrowthSettings, suffix: ReactNode, hint?: string) => (
    <Field label={t(`growth.set.f.${k}`)} hint={hint} error={errors[k]}>
      {(id) => <Input id={id} inputMode="numeric" className="ltr" value={String(v[k])} onChange={(e) => setV((s) => ({ ...s, [k]: Number(e.target.value.replace(/\D/g, '') || 0) }))} trailing={<span className="text-xs font-semibold">{suffix}</span>} />}
    </Field>
  );
  const money = (k: (typeof MONEY)[number]) => (
    <Field label={t(`growth.set.f.${k}`)} error={errors[k]}>
      {(id) => <Input id={id} inputMode="decimal" className="ltr" value={egp[k]} onChange={(e) => setEgp((s) => ({ ...s, [k]: e.target.value }))} trailing={<span className="text-xs font-semibold">{t('growth.set.egp')}</span>} />}
    </Field>
  );
  return (
    <Card>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('ops.settings.group.growth')}</h2>
          <p className="text-sm text-ink-500">{t('ops.settings.desc.growth')}</p>
        </div>
        <span className="text-xs text-ink-400">{row.updatedAt ? t('growth.set.updated', { ago: ago(row.updatedAt) }) : t('growth.set.never')}{row.updatedBy ? ` · ${row.updatedBy.name}` : ''}</span>
      </div>
      <div className="space-y-8">
        <section className="space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('growth.set.public')}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {toggle('signupEnabled', t('growth.set.signupHint'))}
            {toggle('recruitmentEnabled', t('growth.set.recruitmentHint'))}
            {toggle('calculatorEnabled', t('growth.set.calculatorHint'))}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('growth.set.f.calculatorPlanId')} hint={t('growth.set.planHint')} error={errors.calculatorPlanId}>
              {(id) => <Select id={id} value={v.calculatorPlanId} onChange={(e) => setV((s) => ({ ...s, calculatorPlanId: e.target.value }))} placeholder={t('growth.set.defaultPlan')} options={(plans.data ?? []).map((p) => ({ value: p.id, label: p.name }))} />}
            </Field>
            {int('maxDocumentMb', t('growth.set.mb'), t('growth.set.mbHint'))}
          </div>
        </section>
        <section className="space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('growth.set.training')}</h3>
          {toggle('trainingRequired', t('growth.set.trainingHint'))}
          <div className="grid gap-4 sm:grid-cols-2">
            {int('trainingPassMarkPct', '%')}
            {int('trainingQuestionsPerAttempt', t('growth.set.questions'))}
          </div>
        </section>
        <section className="space-y-3">
          <h3 className="text-sm font-bold uppercase tracking-wide text-ink-500">{t('growth.set.referrals')}</h3>
          {toggle('referralsEnabled', t('growth.set.referralsHint'))}
          <div className="grid gap-4 sm:grid-cols-2">
            {money('heroReferralBonusCents')}
            {int('heroReferralDeliveries', t('growth.set.deliveries'))}
            {money('brandReferralBonusCents')}
            {int('brandReferralOrders', t('growth.set.orders'))}
          </div>
          <p className="text-xs text-ink-500">{t('growth.set.referralRule')}</p>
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
  );
}
