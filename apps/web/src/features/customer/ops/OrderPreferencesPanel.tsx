import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ClipboardList, Lock, PhoneCall } from 'lucide-react';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { useAuth } from '@/lib/auth';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, CardHeader, Modal, Skeleton } from '@/components/ui';
import { EMPTY_PREFS, fieldOf, isEmptyPrefs, PreferenceChips, PreferencesForm, preferencesBody } from '../shared';
import type { PreferencesView, PreferenceValues } from '../types';
import '../i18n';

/** Ops / brand order page (v1.2 customer): the customer's delivery instructions; Ops can record them from a call. */
export function OrderPreferencesPanel({ orderId }: { orderId: string }) {
  const { t } = useI18n();
  const { can, me } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['order-prefs', orderId], queryFn: () => api<PreferencesView>(`/orders/${orderId}/delivery-preferences`), retry: false });
  const [draft, setDraft] = useState<PreferenceValues | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof PreferenceValues, string>>>({});
  const save = useMutation({
    mutationFn: (v: PreferenceValues) => api<PreferencesView>(`/orders/${orderId}/delivery-preferences`, { method: 'PUT', body: preferencesBody(v) }),
    onSuccess: (view) => {
      qc.setQueryData(['order-prefs', orderId], view);
      void qc.invalidateQueries({ queryKey: ['order', orderId] });
      setDraft(null);
      toast.success(t('cx.prefs.saved'));
    },
    onError: (e) => {
      const f = fieldOf(e);
      if (f) setErrors({ [f]: errorMessage(e) });
      else toast.error(errorMessage(e));
    },
  });
  const v = q.data;
  if (q.isLoading) return <Skeleton className="h-28" />;
  if (!v || !v.enabled || v.lockedReason === 'NOT_A_DELIVERY') return null;
  const has = !!v.preferences && !isEmptyPrefs(v.preferences);
  const staff = me?.portal === 'ops';
  const canRecord = staff && can('orders.update') && v.canEdit;
  if (!has && !canRecord) return null;
  return (
    <Card>
      <CardHeader
        title={<span className="inline-flex items-center gap-2"><ClipboardList className="h-4 w-4 text-turtle-600" />{t('cx.prefs.opsTitle')}</span>}
        subtitle={has && v.source ? `${t(`cx.prefs.source.${v.source}`)}${v.updatedAt ? ` · ${t('cx.prefs.updated', { ago: ago(v.updatedAt) })}` : ''}` : undefined}
        actions={canRecord ? <Button size="xs" variant="outline" icon={<PhoneCall className="h-3.5 w-3.5" />} onClick={() => { setErrors({}); setDraft({ ...EMPTY_PREFS, ...(v.preferences ?? {}) }); }}>{t('cx.prefs.opsRecord')}</Button> : undefined}
      />
      {has ? <PreferenceChips p={v.preferences!} windows={v.windows} /> : <p className="text-sm text-ink-500">{t('cx.prefs.opsEmpty')}</p>}
      {has && !v.canEdit && <p className="mt-3 flex items-center gap-1.5 text-xs text-ink-500"><Lock className="h-3.5 w-3.5" />{t('cx.prefs.locked')}</p>}
      <Modal
        open={!!draft}
        onClose={() => setDraft(null)}
        title={t('cx.prefs.opsRecord')}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDraft(null)}>{t('action.cancel')}</Button>
            <Button loading={save.isPending} onClick={() => draft && save.mutate(draft)}>{t('cx.prefs.save')}</Button>
          </>
        }
      >
        {draft && <PreferencesForm value={draft} onChange={(x) => { setDraft(x); setErrors({}); }} windows={v.windows} errors={errors} />}
      </Modal>
    </Card>
  );
}
