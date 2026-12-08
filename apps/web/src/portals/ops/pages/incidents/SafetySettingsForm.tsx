import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { ago } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Field, Input, Select, Switch } from '@/components/ui';
import './i18n';

export interface SafetySettings {
  opsEmergencyPhone: string;
  policeNumber: string;
  ambulanceNumber: string;
  sosAlertPhone: string;
  sosAlertChannel: 'SMS' | 'WHATSAPP';
  sosLocationIntervalSeconds: number;
  ticketForReports: boolean;
}
type Row = { key: string; value: SafetySettings; defaults: SafetySettings; updatedAt: string | null; updatedBy: { id: string; name: string } | null };
const TEXT = ['opsEmergencyPhone', 'policeNumber', 'ambulanceNumber', 'sosAlertPhone'] as const;
const KEYS = [...TEXT, 'sosAlertChannel', 'sosLocationIntervalSeconds', 'ticketForReports'] as const;

/** Ops settings → Hero safety: numbers on the SOS screen and the SOS text alert. */
export function SafetySettingsForm({ row }: { row: Row }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [v, setV] = useState<SafetySettings>(row.value);
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  useEffect(() => setV(row.value), [row.value]);
  const dirty = KEYS.some((k) => v[k] !== row.value[k]);
  const save = useMutation({
    mutationFn: (patch: Partial<SafetySettings>) => api('/settings/safety', { method: 'PUT', body: { value: patch } }),
    onSuccess: () => {
      toast.success(t('ops.safety.saved'));
      setErrors({});
      void qc.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        const list = (e.details as { errors?: Array<{ field: string; message: string }> } | undefined)?.errors ?? [];
        setErrors(Object.fromEntries(list.map((x) => [x.field.replace(/^value\./, ''), x.message])));
      }
      toast.error(errorMessage(e));
    },
  });
  const submit = () => {
    const patch: Partial<SafetySettings> = {};
    for (const k of KEYS) if (v[k] !== row.value[k]) (patch as Record<string, unknown>)[k] = typeof v[k] === 'string' ? (v[k] as string).trim() : v[k];
    save.mutate(patch);
  };
  const set = <K extends keyof SafetySettings>(k: K, val: SafetySettings[K]) => setV((s) => ({ ...s, [k]: val }));

  return (
    <Card>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('ops.settings.group.safety')}</h2>
          <p className="text-sm text-ink-500">{t('ops.settings.desc.safety')}</p>
        </div>
        {row.updatedAt && <span className="text-xs text-ink-400">{ago(row.updatedAt)}{row.updatedBy ? ` · ${row.updatedBy.name}` : ''}</span>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {TEXT.map((k) => (
          <Field key={k} label={t(`ops.safety.f.${k}`)} hint={k === 'opsEmergencyPhone' || k === 'sosAlertPhone' ? t(`ops.safety.h.${k}`) : undefined} error={errors[k]}>
            {(id) => <Input id={id} type="tel" inputMode="tel" className="ltr" value={v[k]} onChange={(e) => set(k, e.target.value)} />}
          </Field>
        ))}
        <Field label={t('ops.safety.f.sosAlertChannel')} error={errors.sosAlertChannel}>
          {(id) => <Select id={id} value={v.sosAlertChannel} onChange={(e) => set('sosAlertChannel', e.target.value as SafetySettings['sosAlertChannel'])} options={[{ value: 'SMS', label: 'SMS' }, { value: 'WHATSAPP', label: 'WhatsApp' }]} />}
        </Field>
        <Field label={t('ops.safety.f.sosLocationIntervalSeconds')} error={errors.sosLocationIntervalSeconds}>
          {(id) => <Input id={id} type="number" min={5} max={120} inputMode="numeric" className="ltr" value={String(v.sosLocationIntervalSeconds)} onChange={(e) => set('sosLocationIntervalSeconds', Number(e.target.value) || 0)} />}
        </Field>
      </div>
      <div className="mt-5">
        <Switch checked={v.ticketForReports} onChange={(val) => set('ticketForReports', val)} label={t('ops.safety.f.ticketForReports')} />
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
        <Button variant="ghost" size="sm" onClick={() => setV(row.defaults)}>{t('ops.settings.defaults')}</Button>
        <div className="flex items-center gap-2">
          {dirty && <Badge tone="warning" dot>{t('ops.settings.unsaved')}</Badge>}
          <Button variant="outline" disabled={!dirty} onClick={() => setV(row.value)}>{t('ops.settings.reset')}</Button>
          <Button loading={save.isPending} disabled={!dirty} onClick={submit}>{t('action.save')}</Button>
        </div>
      </div>
    </Card>
  );
}
