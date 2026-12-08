import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Info, RotateCcw, Save } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { ago } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Field, Input, Select, Switch } from '@/components/ui';
import { Notice, Section } from '@/portals/ops/components/opsb';
import type { CustomerSettings, FeePayer } from '../types';
import '../i18n';

interface Row { value: CustomerSettings; defaults: CustomerSettings; updatedAt: string | null; updatedBy: { id: string; name: string } | null }

type NumKey = { [K in keyof CustomerSettings]: CustomerSettings[K] extends number ? K : never }[keyof CustomerSettings];
type BoolKey = { [K in keyof CustomerSettings]: CustomerSettings[K] extends boolean ? K : never }[keyof CustomerSettings];
const RANGES: Record<NumKey, [number, number]> = {
  whatsappFallbackMinutes: [0, 1440], messageMaxAttempts: [1, 8], returnWindowDays: [1, 90], botRateLimitPerMinute: [1, 120], botSessionMinutes: [5, 1440],
};

/** Ops settings → Customer (PUT /settings/customer). */
export function CustomerSettingsForm({ row }: { row: Row }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [v, setV] = useState<CustomerSettings>(row.value);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  useEffect(() => { setV(row.value); }, [row.value]);
  const dirty = JSON.stringify(v) !== JSON.stringify(row.value);
  const m = useMutation({
    mutationFn: (patch: Partial<CustomerSettings>) => api('/settings/customer', { method: 'PUT', body: { value: patch } }),
    onSuccess: () => { toast.success(t('cx.set.saved')); setErrors({}); void qc.invalidateQueries({ queryKey: ['settings'] }); },
    onError: (e) => {
      if (e instanceof ApiError) {
        const list = (e.details as { errors?: Array<{ field: string; message: string }> } | undefined)?.errors ?? [];
        setErrors(Object.fromEntries(list.map((x) => [x.field.replace(/^value\./, ''), x.message])));
      }
      toast.error(errorMessage(e));
    },
  });
  const set = <K extends keyof CustomerSettings>(k: K, val: CustomerSettings[K]) => {
    setV((s) => ({ ...s, [k]: val }));
    setErrors((e) => ({ ...e, [k]: undefined }));
  };
  const save = () => {
    const e: Record<string, string> = {};
    for (const [k, [min, max]] of Object.entries(RANGES) as Array<[NumKey, [number, number]]>) {
      const n = v[k];
      if (!Number.isInteger(n) || n < min || n > max) e[k] = `${t('cx.set.invalid')} (${min} – ${max})`;
    }
    setErrors(e);
    if (Object.keys(e).length) return;
    const patch: Partial<CustomerSettings> = {};
    for (const k of Object.keys(v) as Array<keyof CustomerSettings>) if (v[k] !== row.value[k]) (patch as Record<string, unknown>)[k] = v[k];
    m.mutate(patch);
  };
  const num = (k: NumKey, label: string, opts: { hint?: string; unit?: string } = {}) => (
    <Field label={label} hint={opts.hint} error={errors[k]}>
      {(id) => <Input id={id} type="number" dir="ltr" min={RANGES[k][0]} max={RANGES[k][1]} value={Number.isFinite(v[k]) ? v[k] : ''} onChange={(e) => set(k, Math.round(Number(e.target.value)))} invalid={!!errors[k]} trailing={opts.unit ? <span className="text-xs text-ink-500">{opts.unit}</span> : undefined} />}
    </Field>
  );
  const toggle = (k: BoolKey, label: ReactNode) => (
    <div className="rounded-xl border border-ink-100 px-4 py-3 dark:border-ink-800 sm:col-span-2">
      <Switch checked={v[k]} onChange={(val) => set(k, val)} label={label} />
    </div>
  );

  return (
    <div className="space-y-5">
      <Notice icon={<Info className="h-4 w-4" />}>{t('cx.set.desc')}</Notice>
      <Section title={t('cx.set.messages')}>
        <div className="grid gap-4 sm:grid-cols-2">
          {toggle('smsFallbackEnabled', t('cx.set.smsFallbackEnabled'))}
          {num('whatsappFallbackMinutes', t('cx.set.whatsappFallbackMinutes'), { hint: t('cx.set.whatsappFallbackMinutesHint'), unit: t('cx.set.min') })}
          {num('messageMaxAttempts', t('cx.set.messageMaxAttempts'), { hint: t('cx.set.messageMaxAttemptsHint') })}
        </div>
      </Section>
      <Section title={t('cx.set.prefs')}>
        <div className="grid gap-4 sm:grid-cols-2">
          {toggle('preferencesEnabled', t('cx.set.preferencesEnabled'))}
          {toggle('rememberPreferences', t('cx.set.rememberPreferences'))}
        </div>
      </Section>
      <Section title={t('cx.set.returns')}>
        <div className="grid gap-4 sm:grid-cols-2">
          {toggle('returnsEnabled', t('cx.set.returnsEnabled'))}
          {num('returnWindowDays', t('cx.set.returnWindowDays'), { unit: t('cx.returns.policy.days') })}
          <Field label={t('cx.set.returnFeePayer')}>
            {(id) => <Select id={id} value={v.returnFeePayer} onChange={(e) => set('returnFeePayer', e.target.value as FeePayer)} options={[{ value: 'CUSTOMER', label: t('cx.ret.payer.CUSTOMER') }, { value: 'BRAND', label: t('cx.ret.payer.BRAND') }]} />}
          </Field>
          {toggle('exchangeAllowed', t('cx.set.exchangeAllowed'))}
          {toggle('returnAutoApprove', t('cx.set.returnAutoApprove'))}
        </div>
      </Section>
      <Section title={t('cx.set.bot')}>
        <div className="grid gap-4 sm:grid-cols-2">
          {toggle('botEnabled', t('cx.set.botEnabled'))}
          {num('botRateLimitPerMinute', t('cx.set.botRateLimitPerMinute'))}
          {num('botSessionMinutes', t('cx.set.botSessionMinutes'), { unit: t('cx.set.min') })}
        </div>
      </Section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ink-500">{row.updatedAt ? `${t('cx.set.updated', { ago: ago(row.updatedAt) })}${row.updatedBy ? ` · ${row.updatedBy.name}` : ''}` : t('cx.set.never')}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" icon={<RotateCcw className="h-4 w-4" />} onClick={() => setV(row.defaults)}>{t('ops.settings.defaults')}</Button>
          <Button variant="outline" disabled={!dirty} onClick={() => { setV(row.value); setErrors({}); }}>{t('ops.settings.reset')}</Button>
          <Button icon={<Save className="h-4 w-4" />} disabled={!dirty} loading={m.isPending} onClick={save}>{t('action.save')}</Button>
        </div>
      </div>
    </div>
  );
}
