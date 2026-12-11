import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleDashed, Info, RefreshCw, Trash2, XCircle, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { ago } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, ConfirmDialog, Skeleton } from '@/components/ui';
import { CopyButton } from '@/portals/brand/components/common';
import { PLATFORMS, isStoreProvider } from './catalog';
import type { Connection, WebhookStatus } from './types';
import './i18n';

export function CopyRow({ label, value, secret }: { label: ReactNode; value: string; secret?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="mb-1 text-xs font-semibold text-ink-500">{label}</p>
      <div className={cn('flex items-center gap-1 rounded-lg px-2 py-1', secret ? 'bg-amber-50 dark:bg-amber-950/40' : 'bg-ink-50 dark:bg-ink-800/60')} dir="ltr">
        <code className="min-w-0 flex-1 truncate font-mono text-xs">{value}</code>
        <CopyButton value={value} size="xs" />
      </div>
    </div>
  );
}

export function Note({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'ok' | 'bad'; children: ReactNode }) {
  const styles = {
    info: 'bg-sky-50 text-sky-900 dark:bg-sky-950/60 dark:text-sky-200',
    warn: 'bg-amber-50 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200',
    ok: 'bg-turtle-50 text-turtle-800 dark:bg-turtle-950 dark:text-turtle-200',
    bad: 'bg-red-50 text-red-800 dark:bg-red-950/60 dark:text-red-200',
  };
  const Icon = tone === 'info' ? Info : tone === 'warn' ? AlertTriangle : tone === 'ok' ? CheckCircle2 : XCircle;
  return (
    <div className={cn('flex items-start gap-2 rounded-xl px-3 py-2 text-sm', styles[tone])}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

/** The copy-paste route: webhook URL, secret and the store-side steps. Works for every platform. */
export function ManualWebhookSteps({ conn }: { conn: Connection }) {
  const { t } = useI18n();
  if (!isStoreProvider(conn.provider)) return null;
  const p = PLATFORMS[conn.provider];
  const withToken = p.tokenInUrl && conn.inboundSecret ? `${conn.webhookUrl}?token=${encodeURIComponent(conn.inboundSecret)}` : null;
  return (
    <div className="space-y-3">
      <CopyRow label={t('integ.wh.url')} value={conn.webhookUrl} />
      {withToken && <CopyRow label={t('integ.wh.urlWithToken')} value={withToken} secret />}
      {conn.inboundSecret ? p.usesOurSecret && <CopyRow label={t('integ.wh.secret')} value={conn.inboundSecret} secret /> : (p.usesOurSecret || p.tokenInUrl) && <Note tone="info">{t('integ.wh.secretOwnerOnly')}</Note>}
      <ol className="list-decimal space-y-2 ps-5 text-sm text-ink-700 dark:text-ink-200">
        {Array.from({ length: p.manualSteps }, (_, i) => <li key={i}>{t(`integ.manual.${p.provider}.${i + 1}`)}</li>)}
      </ol>
      {conn.inboundSecret && (p.usesOurSecret || p.tokenInUrl) && <p className="text-xs text-ink-500">{t('integ.wh.keepPrivate')}</p>}
    </div>
  );
}

/**
 * Webhook setup for a connection: one click where the platform's API allows
 * it (register, check, repair, remove), and the manual steps as the fallback.
 */
export function WebhookSetup({ conn, canManage, defaultManualOpen }: { conn: Connection; canManage: boolean; defaultManualOpen?: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const auto = conn.capabilities.autoWebhooks;
  const blocked = auto && !!conn.webhooks.blocker;
  const live = useQuery({
    queryKey: ['integration', conn.id, 'webhooks'],
    queryFn: () => api<WebhookStatus>(`/integrations/${conn.id}/webhooks`),
    enabled: auto && !blocked,
    staleTime: 60_000,
    retry: false,
  });
  const refresh = (s?: WebhookStatus) => {
    if (s) qc.setQueryData(['integration', conn.id, 'webhooks'], s);
    qc.invalidateQueries({ queryKey: ['integrations'] });
    qc.invalidateQueries({ queryKey: ['integration', conn.id], exact: true });
    qc.invalidateQueries({ queryKey: ['integration-events'] });
  };
  const register = useMutation({
    mutationFn: () => api<WebhookStatus>(`/integrations/${conn.id}/webhooks/register`, { method: 'POST' }),
    onSuccess: (s) => { refresh(s); toast.success(t('integ.wh.registered')); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => api<WebhookStatus>(`/integrations/${conn.id}/webhooks`, { method: 'DELETE' }),
    onSuccess: (s) => { setConfirmRemove(false); refresh(s); toast.success(t('integ.wh.removed')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const status = live.data;
  const registered = status?.registered ?? conn.webhooks.registered;
  const someRegistered = status?.topics.some((x) => x.registered) ?? registered;
  const provider = isStoreProvider(conn.provider) ? PLATFORMS[conn.provider] : null;

  return (
    <div className="space-y-4">
      {auto && (
        <div className="space-y-3">
          {blocked ? (
            <Note tone="warn">{conn.capabilities.apiCredentials ? t('integ.wh.needSecret') : t('integ.wh.needCreds', { p: provider?.label ?? conn.provider })}</Note>
          ) : live.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : live.isError ? (
            <Note tone="bad">{errorMessage(live.error)}</Note>
          ) : (
            <>
              <div className={cn('flex items-start gap-3 rounded-xl px-3 py-3', registered ? 'bg-turtle-50 dark:bg-turtle-950' : 'bg-ink-50 dark:bg-ink-800/60')}>
                {registered ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-turtle-600" /> : <CircleDashed className="mt-0.5 h-5 w-5 shrink-0 text-ink-400" />}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink-900 dark:text-white">{registered ? t('integ.wh.autoOn') : someRegistered ? t('integ.wh.autoPartial') : t('integ.wh.autoOff')}</p>
                  <p className="text-sm text-ink-600 dark:text-ink-300">{registered ? t('integ.wh.autoOnHint') : t('integ.wh.autoOffHint', { p: provider?.label ?? conn.provider })}</p>
                  {status?.checkedAt && <p className="mt-0.5 text-xs text-ink-400">{t('integ.wh.checked', { when: ago(status.checkedAt) })}</p>}
                </div>
              </div>
              {status?.problem && <Note tone="bad">{status.problem}</Note>}
              {!!status?.topics.length && (
                <ul className="grid gap-1.5 sm:grid-cols-2">
                  {status.topics.map((x) => (
                    <li key={x.topic} className="flex items-center gap-2 rounded-lg border border-ink-100 px-2.5 py-1.5 text-sm dark:border-ink-800">
                      {x.registered ? <CheckCircle2 className="h-4 w-4 shrink-0 text-turtle-600" /> : <XCircle className="h-4 w-4 shrink-0 text-red-500" />}
                      <span className="ltr min-w-0 flex-1 truncate font-mono text-xs">{x.topic}</span>
                      {x.status && x.status !== 'active' && <span className="text-xs text-amber-700">{x.status}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {canManage && !blocked && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" icon={registered ? <RefreshCw className="h-3.5 w-3.5" /> : <Zap className="h-3.5 w-3.5" />} variant={registered ? 'outline' : undefined} loading={register.isPending} onClick={() => register.mutate()}>
                {registered ? t('integ.wh.reregister') : someRegistered ? t('integ.wh.repair') : t('integ.wh.register')}
              </Button>
              <Button size="sm" variant="ghost" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={live.isFetching && !live.isLoading} onClick={() => live.refetch()}>{t('integ.wh.check')}</Button>
              {someRegistered && <Button size="sm" variant="ghost" className="text-red-600" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setConfirmRemove(true)}>{t('integ.wh.remove')}</Button>}
            </div>
          )}
        </div>
      )}
      {auto ? (
        <details className="group rounded-xl border border-ink-100 dark:border-ink-800" open={defaultManualOpen || blocked}>
          <summary className="cursor-pointer select-none px-3 py-2.5 text-sm font-semibold text-ink-700 dark:text-ink-200">{t('integ.wh.manualTitle')}</summary>
          <div className="border-t border-ink-100 p-3 dark:border-ink-800"><ManualWebhookSteps conn={conn} /></div>
        </details>
      ) : (
        <>
          <Note tone="info">{t('integ.wh.manualOnly', { p: provider?.label ?? conn.provider })}</Note>
          <ManualWebhookSteps conn={conn} />
        </>
      )}
      <ConfirmDialog open={confirmRemove} onClose={() => setConfirmRemove(false)} onConfirm={() => remove.mutate()} loading={remove.isPending} danger title={t('integ.wh.removeTitle')} description={t('integ.wh.removeBody')} confirmLabel={t('integ.wh.remove')} />
    </div>
  );
}
