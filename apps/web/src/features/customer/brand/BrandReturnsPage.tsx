import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Info, Save, Settings2 } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, CardHeader, Field, Input, PageHeader, Select, Skeleton, Switch } from '@/components/ui';
import { ReturnsBoard } from '../returns/ReturnsBoard';
import { ReasonChips } from '../shared';
import type { ReturnPolicy, ReturnPolicyView } from '../types';
import '../i18n';

/** Brand portal → Returns: the request queue plus this brand's return policy. */
export default function BrandReturnsPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const [showPolicy, setShowPolicy] = useState(false);
  return (
    <div className="space-y-6">
      <PageHeader
        title={t('cx.returns.title')}
        subtitle={t('cx.returns.brandSubtitle')}
        actions={<Button variant="outline" icon={<Settings2 className="h-4 w-4" />} onClick={() => setShowPolicy((s) => !s)} aria-expanded={showPolicy}>{t('cx.returns.policy')}</Button>}
      />
      {showPolicy && <PolicyCard canEdit={can('orders.update')} />}
      <ReturnsBoard mode="brand" />
    </div>
  );
}

function PolicyCard({ canEdit }: { canEdit: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['returns', 'policy'], queryFn: () => api<ReturnPolicyView>('/returns/policy') });
  const [v, setV] = useState<ReturnPolicy | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (q.data) setV(q.data.policy); }, [q.data]);
  const save = useMutation({
    mutationFn: (p: ReturnPolicy) => api<ReturnPolicyView>('/returns/policy', {
      method: 'PUT',
      body: { enabled: p.enabled, windowDays: p.windowDays, allowedReasons: p.allowedReasons, feePayer: p.feePayer, exchangeAllowed: p.exchangeAllowed, autoApprove: p.autoApprove },
    }),
    onSuccess: (view) => { qc.setQueryData(['returns', 'policy'], view); toast.success(t('cx.returns.policy.saved')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (q.isLoading || !v || !q.data) return <Skeleton className="h-64" />;
  const dirty = JSON.stringify(v) !== JSON.stringify(q.data.policy);
  const set = <K extends keyof ReturnPolicy>(k: K, val: ReturnPolicy[K]) => { setV({ ...v, [k]: val }); setError(null); };
  const submit = () => {
    if (!Number.isInteger(v.windowDays) || v.windowDays < 1 || v.windowDays > 90) return setError(t('cx.set.invalid'));
    if (!v.allowedReasons.length) return setError(t('cx.returns.policy.pickReason'));
    save.mutate(v);
  };
  const toggle = (k: 'enabled' | 'exchangeAllowed' | 'autoApprove', label: string, hint?: string) => (
    <div className="rounded-xl border border-ink-100 px-4 py-3 dark:border-ink-800">
      <Switch checked={v[k]} onChange={(val) => set(k, val)} disabled={!canEdit} label={label} />
      {hint && <p className="mt-1 ps-14 text-xs text-ink-500">{hint}</p>}
    </div>
  );
  return (
    <Card>
      <CardHeader title={t('cx.returns.policy')} subtitle={t('cx.returns.policyHint')} />
      {!q.data.networkEnabled && (
        <p className="mb-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
          <Info className="mt-0.5 h-4 w-4 shrink-0" />{t('cx.returns.policy.networkOff')}
        </p>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {toggle('enabled', t('cx.returns.policy.enabled'))}
        {toggle('exchangeAllowed', t('cx.returns.policy.exchange'))}
        <Field label={t('cx.returns.policy.window')}>
          {(id) => <Input id={id} type="number" dir="ltr" min={1} max={90} disabled={!canEdit} value={v.windowDays} onChange={(e) => set('windowDays', Math.round(Number(e.target.value)))} trailing={<span className="text-xs text-ink-500">{t('cx.returns.policy.days')}</span>} />}
        </Field>
        <Field label={t('cx.returns.policy.payer')}>
          {(id) => <Select id={id} disabled={!canEdit} value={v.feePayer} onChange={(e) => set('feePayer', e.target.value as ReturnPolicy['feePayer'])} options={[{ value: 'CUSTOMER', label: t('cx.ret.payer.CUSTOMER') }, { value: 'BRAND', label: t('cx.ret.payer.BRAND') }]} />}
        </Field>
        <div className="md:col-span-2">
          <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('cx.returns.policy.reasons')}</p>
          <ReasonChips options={q.data.reasons} value={v.allowedReasons} onChange={(r) => set('allowedReasons', r)} disabled={!canEdit} />
        </div>
        <div className="md:col-span-2">{toggle('autoApprove', t('cx.returns.policy.auto'), t('cx.returns.policy.autoHint'))}</div>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}
      {canEdit && (
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" disabled={!dirty} onClick={() => { setV(q.data!.policy); setError(null); }}>{t('action.cancel')}</Button>
          <Button icon={<Save className="h-4 w-4" />} disabled={!dirty} loading={save.isPending} onClick={submit}>{t('action.save')}</Button>
        </div>
      )}
    </Card>
  );
}
