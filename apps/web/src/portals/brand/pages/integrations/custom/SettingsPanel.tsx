import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, ConfirmDialog, Field, Input, Select, Switch } from '@/components/ui';
import { useLocations } from '@/portals/brand/components/common';
import type { CustomConnection } from './types';

const formOf = (c: CustomConnection) => ({
  name: c.name,
  service: c.settings.defaultServiceLevel,
  weight: String(c.settings.defaultWeightGrams / 1000),
  pickupLocationId: c.settings.pickupLocationId ?? '',
  autoCreate: c.settings.autoCreate,
  allowUrlToken: c.auth.allowUrlToken,
  signatureHeader: c.auth.signatureHeader ?? '',
  signingSecret: '',
});

/** Name, order defaults, security options, pause / new secret / delete. */
export function SettingsPanel({ conn, isOwner, onChanged, onDeleted }: { conn: CustomConnection; isOwner: boolean; onChanged: (c?: CustomConnection) => void; onDeleted: () => void }) {
  const { t } = useI18n();
  const locations = useLocations();
  const [f, setF] = useState(formOf(conn));
  const [confirm, setConfirm] = useState<'rotate' | 'delete' | null>(null);
  useEffect(() => {
    setF(formOf(conn));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn.id, conn.updatedAt]);
  const nameOk = f.name.trim().length >= 2;
  const headerOk = !f.signatureHeader.trim() || /^[A-Za-z0-9-]{1,60}$/.test(f.signatureHeader.trim());

  const save = useMutation({
    mutationFn: () =>
      api<CustomConnection>(`/integrations/custom/${conn.id}`, {
        method: 'PATCH',
        body: {
          name: f.name.trim(),
          settings: { autoCreate: f.autoCreate, defaultServiceLevel: f.service, defaultWeightGrams: Math.max(1, Math.round(Number(f.weight) * 1000) || 1000), pickupLocationId: f.pickupLocationId || null },
          auth: { allowUrlToken: f.allowUrlToken, signatureHeader: f.signatureHeader.trim() || null },
          ...(f.signingSecret.trim() ? { signingSecret: f.signingSecret.trim() } : {}),
        },
      }),
    onSuccess: (c) => { toast.success(t('brand.custom.set.saved')); onChanged(c); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const pause = useMutation({
    mutationFn: () => api<CustomConnection>(`/integrations/custom/${conn.id}`, { method: 'PATCH', body: { status: conn.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED' } }),
    onSuccess: (c) => onChanged(c),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const rotate = useMutation({
    mutationFn: () => api(`/integrations/custom/${conn.id}/rotate-secret`, { method: 'POST' }),
    onSuccess: () => { setConfirm(null); toast.success(t('brand.custom.rotated')); onChanged(); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(`/integrations/custom/${conn.id}`, { method: 'DELETE' }),
    onSuccess: () => { setConfirm(null); toast.success(t('brand.custom.deleted')); onDeleted(); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <div className="grid gap-6 xl:grid-cols-2 [&>*]:min-w-0">
      <Card>
        <h3 className="mb-4 font-semibold text-ink-900 dark:text-white">{t('brand.custom.set.general')}</h3>
        <div className="space-y-4">
          <Field label={t('brand.custom.set.name')} required error={!nameOk ? t('brand.custom.create.nameErr') : undefined}>
            {(id) => <Input id={id} value={f.name} maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} />}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('brand.custom.set.service')}>
              {(id) => <Select id={id} value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })} options={['STANDARD', 'SAME_DAY', 'EXPRESS'].map((s) => ({ value: s, label: t(`brand.custom.service.${s}`) }))} />}
            </Field>
            <Field label={t('brand.custom.set.weight')}>
              {(id) => <Input id={id} type="number" min={0.1} step={0.1} dir="ltr" value={f.weight} onChange={(e) => setF({ ...f, weight: e.target.value })} trailing={<span className="text-xs">{t('brand.custom.set.kg')}</span>} />}
            </Field>
          </div>
          <Field label={t('brand.custom.set.pickup')}>
            {(id) => <Select id={id} value={f.pickupLocationId} onChange={(e) => setF({ ...f, pickupLocationId: e.target.value })} placeholder={t('brand.custom.set.defaultLocation')} options={(locations.data ?? []).filter((l) => l.isActive).map((l) => ({ value: l.id, label: l.name }))} />}
          </Field>
          <Switch checked={f.autoCreate} onChange={(v) => setF({ ...f, autoCreate: v })} label={t('brand.custom.set.autoCreate')} />
        </div>
      </Card>

      <div className="space-y-6">
        <Card>
          <h3 className="mb-4 font-semibold text-ink-900 dark:text-white">{t('brand.custom.set.security')}</h3>
          <div className="space-y-4">
            <div>
              <Switch checked={f.allowUrlToken} onChange={(v) => setF({ ...f, allowUrlToken: v })} label={t('brand.custom.set.allowUrlToken')} />
              <p className="mt-1 text-xs text-ink-500">{t('brand.custom.set.allowUrlTokenHint')}</p>
            </div>
            <Field label={t('brand.custom.set.signatureHeader')} hint={t('brand.custom.set.signatureHeaderHint')} error={!headerOk ? t('brand.custom.set.headerErr') : undefined}>
              {(id) => <Input id={id} dir="ltr" className="font-mono" value={f.signatureHeader} onChange={(e) => setF({ ...f, signatureHeader: e.target.value })} placeholder="X-Webhook-Signature" />}
            </Field>
            <Field label={t('brand.custom.set.signingSecret')} hint={t('brand.custom.set.signingSecretHint')}>
              {(id) => <Input id={id} dir="ltr" type="password" autoComplete="off" className="font-mono" value={f.signingSecret} onChange={(e) => setF({ ...f, signingSecret: e.target.value })} placeholder={conn.signingSecretSet ? t('brand.custom.set.signingSecretSet') : ''} />}
            </Field>
          </div>
        </Card>
        <div className="flex justify-end">
          <Button loading={save.isPending} disabled={!nameOk || !headerOk} onClick={() => save.mutate()}>{t('action.save')}</Button>
        </div>

        <Card>
          <h3 className="mb-1 font-semibold text-ink-900 dark:text-white">{t('brand.custom.set.danger')}</h3>
          {conn.status === 'PAUSED' && <p className="mb-3 text-sm text-amber-700 dark:text-amber-300">{t('brand.custom.pausedNote')}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" size="sm" icon={conn.status === 'PAUSED' ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />} loading={pause.isPending} onClick={() => pause.mutate()}>
              {conn.status === 'PAUSED' ? t('brand.custom.resume') : t('brand.custom.pause')}
            </Button>
            {isOwner && <Button variant="outline" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => setConfirm('rotate')}>{t('brand.custom.rotate')}</Button>}
            <Button variant="ghost" size="sm" className="text-red-600" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setConfirm('delete')}>{t('brand.custom.delete')}</Button>
          </div>
        </Card>
      </div>

      <ConfirmDialog open={confirm === 'rotate'} onClose={() => setConfirm(null)} onConfirm={() => rotate.mutate()} loading={rotate.isPending} danger title={t('brand.custom.rotateTitle')} description={t('brand.custom.rotateBody')} confirmLabel={t('brand.custom.rotate')} />
      <ConfirmDialog open={confirm === 'delete'} onClose={() => setConfirm(null)} onConfirm={() => remove.mutate()} loading={remove.isPending} danger title={t('brand.custom.deleteTitle', { name: conn.name })} description={t('brand.custom.deleteBody')} confirmLabel={t('brand.custom.delete')} />
    </div>
  );
}
