import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { ago, num as fmt } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Field, Input, Select, Switch } from '@/components/ui';
import type { SecuritySettings, SettingRow } from '../api';
import '../i18n';

type Key = keyof SecuritySettings;
const LIMITS: Partial<Record<Key, [number, number]>> = {
  lockoutThreshold: [0, 50],
  lockoutWindowMinutes: [1, 1440],
  lockoutMinutes: [1, 1440],
  ipLockoutThreshold: [0, 1000],
  apiKeyRotationDays: [7, 730],
  apiKeyOverlapHours: [0, 720],
  backupRetentionDays: [1, 365],
  errorAlertThreshold: [0, 10_000],
  errorAlertWindowMinutes: [1, 1440],
};

/** Ops settings → Security → Policy (the `security` settings group). */
export function PolicyForm({ row }: { row: SettingRow<SecuritySettings> }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [v, setV] = useState<SecuritySettings>(row.value);
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({});
  useEffect(() => setV(row.value), [row.value]);
  const dirty = JSON.stringify(v) !== JSON.stringify(row.value);
  const save = useMutation({
    mutationFn: (patch: Partial<SecuritySettings>) => api('/settings/security', { method: 'PUT', body: { value: patch } }),
    onSuccess: () => { toast.success(t('sec.policy.saved')); setErrors({}); void qc.invalidateQueries({ queryKey: ['settings'] }); },
    onError: (e) => {
      if (e instanceof ApiError) {
        const list = (e.details as { errors?: Array<{ field: string; message: string }> } | undefined)?.errors ?? [];
        setErrors(Object.fromEntries(list.map((x) => [x.field, x.message])));
      }
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const e: Partial<Record<Key, string>> = {};
    for (const [k, [min, max]] of Object.entries(LIMITS) as Array<[Key, [number, number]]>) {
      const n = v[k] as number;
      if (!Number.isInteger(n) || n < min || n > max) e[k] = t('sec.policy.range', { min: fmt(min), max: fmt(max) });
    }
    setErrors(e);
    if (Object.keys(e).length) return;
    const patch: Partial<SecuritySettings> = {};
    for (const k of Object.keys(v) as Key[]) if (v[k] !== row.value[k]) (patch as Record<string, unknown>)[k] = v[k];
    save.mutate(patch);
  };
  const num = (k: Key, unit: string, hint?: string) => (
    <Field label={t(`sec.policy.f.${k}`)} hint={hint ?? t(`sec.policy.h.${k}`)} error={errors[k]}>
      {(id) => <Input id={id} inputMode="numeric" dir="ltr" value={String(v[k])} invalid={!!errors[k]} onChange={(e) => setV((s) => ({ ...s, [k]: Number(e.target.value.replace(/\D/g, '') || 0) }))} trailing={<span className="text-xs font-semibold">{unit}</span>} />}
    </Field>
  );
  const toggle = (k: Key) => (
    <div className="flex items-start justify-between gap-4 rounded-xl border border-ink-100 px-4 py-3 dark:border-ink-800">
      <div>
        <p className="text-sm font-medium text-ink-800 dark:text-ink-100">{t(`sec.policy.f.${k}`)}</p>
        <p className="mt-0.5 text-xs text-ink-500">{t(`sec.policy.h.${k}`)}</p>
      </div>
      <Switch checked={v[k] as boolean} onChange={(val) => setV((s) => ({ ...s, [k]: val }))} label={<span className="sr-only">{t(`sec.policy.f.${k}`)}</span>} />
    </div>
  );
  const group = (title: string, children: ReactNode) => (
    <section>
      <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-ink-500">{title}</h3>
      <div className="grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
  return (
    <Card>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('sec.policy.title')}</h2>
          <p className="text-sm text-ink-500">{t('ops.settings.desc.security')}</p>
        </div>
        <span className="text-xs text-ink-400">{row.updatedAt ? t('sec.policy.updated', { ago: ago(row.updatedAt) }) : t('sec.policy.never')}{row.updatedBy ? ` · ${row.updatedBy.name}` : ''}</span>
      </div>
      <div className="space-y-8">
        {group(t('sec.policy.g.signin'), <>
          <div className="sm:col-span-2">{toggle('twoFactorRequiredForStaff')}</div>
          <div className="sm:col-span-2">{toggle('newDeviceAlerts')}</div>
          {num('lockoutThreshold', t('sec.unit.tries'))}
          {num('lockoutWindowMinutes', t('sec.unit.min'))}
          {num('lockoutMinutes', t('sec.unit.min'))}
          {num('ipLockoutThreshold', t('sec.unit.tries'))}
        </>)}
        {group(t('sec.policy.g.keys'), <>
          {num('apiKeyRotationDays', t('sec.unit.days'))}
          {num('apiKeyOverlapHours', t('sec.unit.hours'))}
        </>)}
        {group(t('sec.policy.g.backups'), <>
          <div className="sm:col-span-2">{toggle('backupEnabled')}</div>
          <Field label={t('sec.policy.f.backupHour')} hint={t('sec.policy.h.backupHour')}>
            {(id) => <Select id={id} value={String(v.backupHour)} onChange={(e) => setV((s) => ({ ...s, backupHour: Number(e.target.value) }))} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))} />}
          </Field>
          {num('backupRetentionDays', t('sec.unit.days'))}
        </>)}
        {group(t('sec.policy.g.alerts'), <>
          {num('errorAlertThreshold', t('sec.unit.times'))}
          {num('errorAlertWindowMinutes', t('sec.unit.min'))}
          <div className="sm:col-span-2">{toggle('statusGapsAsDowntime')}</div>
        </>)}
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
        <Button variant="ghost" size="sm" onClick={() => setV(row.defaults)}>{t('ops.settings.defaults')}</Button>
        <div className="flex items-center gap-2">
          {dirty && <Badge tone="warning" dot>{t('ops.settings.unsaved')}</Badge>}
          <Button variant="outline" disabled={!dirty} onClick={() => { setV(row.value); setErrors({}); }}>{t('ops.settings.reset')}</Button>
          <Button loading={save.isPending} disabled={!dirty} onClick={submit}>{t('action.save')}</Button>
        </div>
      </div>
    </Card>
  );
}
