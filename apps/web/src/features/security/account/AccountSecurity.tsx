import { useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LogOut, MonitorSmartphone, ShieldCheck, ShieldOff } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { ago, dateTime, num } from '@/lib/format';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, ConfirmDialog, ErrorState, Field, Input, Modal, Skeleton } from '@/components/ui';
import type { DeviceSession, TwoFactorSetup, TwoFactorStatus } from '../api';
import { CodeInput, codeReady, DeviceIcon, deviceLabel, RecoveryCodes, SetupKey, Steps } from '../ui';
import '../i18n';

/**
 * Security section of a profile page: two-step login (staff and brand users)
 * and "Where you're signed in" (everyone with a portal account).
 */
export function AccountSecurity({ twoStep = true, className }: { twoStep?: boolean; className?: string }) {
  return (
    <div className={cn('space-y-5', className)}>
      {twoStep && <TwoStepCard />}
      <SignedInDevices />
    </div>
  );
}

function Header({ icon, title, subtitle, end }: { icon: ReactNode; title: ReactNode; subtitle?: ReactNode; end?: ReactNode }) {
  return (
    <div className="mb-4 flex items-start gap-3">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300 [&>svg]:h-5 [&>svg]:w-5">{icon}</span>
      <div className="min-w-0 flex-1">
        <h2 className="font-display text-base font-bold text-ink-900 dark:text-white">{title}</h2>
        {subtitle && <p className="mt-0.5 text-sm text-ink-500">{subtitle}</p>}
      </div>
      {end && <div className="shrink-0">{end}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- two-step login

function TwoStepCard() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['security', 'two-factor'], queryFn: () => api<TwoFactorStatus>('/security/two-factor') });
  const [modal, setModal] = useState<'setup' | 'disable' | 'codes' | null>(null);
  const s = q.data;
  return (
    <Card>
      <Header
        icon={<ShieldCheck />}
        title={t('sec.twoStep.title')}
        subtitle={t('sec.twoStep.subtitle')}
        end={s ? <Badge tone={s.enabled ? 'success' : s.required ? 'danger' : 'neutral'} dot>{s.enabled ? t('sec.twoStep.on') : t('sec.twoStep.off')}</Badge> : null}
      />
      {q.isLoading ? <Skeleton className="h-16" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : s && (
        s.enabled ? (
          <div className="space-y-4">
            <p className="text-sm text-ink-600 dark:text-ink-300">{t('sec.twoStep.onSince', { date: dateTime(s.enabledAt) })}</p>
            <div className={cn('flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-sm ring-1', s.recoveryCodesLeft <= 2 ? 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950 dark:text-amber-200 dark:ring-amber-900' : 'bg-ink-50 text-ink-700 ring-ink-100 dark:bg-ink-800 dark:text-ink-200 dark:ring-ink-700')}>
              <span className="flex items-center gap-2"><KeyRound className="h-4 w-4" />{t('sec.twoStep.codesLeft', { n: num(s.recoveryCodesLeft) })}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" icon={<KeyRound className="h-4 w-4" />} onClick={() => setModal('codes')}>{t('sec.twoStep.newCodes')}</Button>
              {!s.required && <Button variant="ghost" className="text-red-600" icon={<ShieldOff className="h-4 w-4" />} onClick={() => setModal('disable')}>{t('sec.twoStep.turnOff')}</Button>}
            </div>
            {s.required && <p className="text-xs text-ink-500">{t('sec.twoStep.requiredNote')}</p>}
          </div>
        ) : (
          <div className="space-y-4">
            {s.required && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 dark:bg-red-950 dark:text-red-200 dark:ring-red-900">{t('sec.twoStep.requiredOff')}</p>}
            <p className="text-sm text-ink-600 dark:text-ink-300">{t('sec.twoStep.why')}</p>
            <Button icon={<ShieldCheck className="h-4 w-4" />} onClick={() => setModal('setup')}>{t('sec.twoStep.setUp')}</Button>
          </div>
        )
      )}
      {modal === 'setup' && <SetupModal onClose={() => setModal(null)} />}
      {(modal === 'disable' || modal === 'codes') && <PasswordCodeModal mode={modal} onClose={() => setModal(null)} />}
    </Card>
  );
}

function SetupModal({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const start = useMutation({
    mutationFn: () => api<TwoFactorSetup>('/security/two-factor/setup', { method: 'POST' }),
    onSuccess: setSetup,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const enable = useMutation({
    mutationFn: () => api<{ recoveryCodes: string[]; otherSessionsSignedOut: number }>('/security/two-factor/enable', { method: 'POST', body: { code } }),
    onSuccess: (r) => {
      setCodes(r.recoveryCodes);
      if (r.otherSessionsSignedOut) toast.success(t('sec.twoStep.othersOut', { n: num(r.otherSessionsSignedOut) }));
      void qc.invalidateQueries({ queryKey: ['security'] });
    },
    onError: (e) => { setError(errorMessage(e)); setCode(''); },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!codeReady(code)) return setError(t('sec.err.codeFormat'));
    enable.mutate();
  };
  const step = codes ? 2 : setup ? 1 : 0;
  return (
    <Modal open onClose={onClose} title={t('sec.twoStep.setUp')} size="lg" footer={codes ? <Button onClick={onClose}>{t('sec.recovery.saved')}</Button> : undefined}>
      <Steps step={step} labels={[t('sec.setup.step.app'), t('sec.setup.step.code'), t('sec.setup.step.codes')]} />
      {step === 0 && (
        <div className="space-y-4 text-sm text-ink-600 dark:text-ink-300">
          <p>{t('sec.setup.apps')}</p>
          <Button loading={start.isPending} onClick={() => start.mutate()}>{t('sec.setup.start')}</Button>
        </div>
      )}
      {step === 1 && setup && (
        <form onSubmit={submit} className="space-y-5">
          <SetupKey setup={setup} />
          <Field label={t('sec.setup.enterCode')} error={error}>
            {(id) => <CodeInput id={id} value={code} onChange={(v) => { setCode(v); setError(null); }} autoFocus invalid={!!error} />}
          </Field>
          <div className="flex justify-end"><Button type="submit" loading={enable.isPending} disabled={!codeReady(code)}>{t('sec.setup.turnOn')}</Button></div>
        </form>
      )}
      {step === 2 && codes && (
        <div className="space-y-3">
          <p className="text-sm text-ink-600 dark:text-ink-300">{t('sec.recovery.body')}</p>
          <RecoveryCodes codes={codes} />
        </div>
      )}
    </Modal>
  );
}

function PasswordCodeModal({ mode, onClose }: { mode: 'disable' | 'codes'; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const m = useMutation({
    mutationFn: () => api<{ recoveryCodes?: string[] }>(mode === 'disable' ? '/security/two-factor/disable' : '/security/two-factor/recovery-codes', { method: 'POST', body: { password, code } }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['security'] });
      if (mode === 'codes' && r.recoveryCodes) setCodes(r.recoveryCodes);
      else {
        toast.success(t('sec.twoStep.offDone'));
        onClose();
      }
    },
    onError: (e) => setError(errorMessage(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!password) return setError(t('sec.err.password'));
    if (!codeReady(code, recovery)) return setError(recovery ? t('sec.err.recoveryFormat') : t('sec.err.codeFormat'));
    setError(null);
    m.mutate();
  };
  const title = mode === 'disable' ? t('sec.twoStep.turnOff') : t('sec.twoStep.newCodes');
  if (codes) {
    return (
      <Modal open onClose={onClose} title={title} footer={<Button onClick={onClose}>{t('sec.recovery.saved')}</Button>}>
        <p className="mb-3 text-sm text-ink-600 dark:text-ink-300">{t('sec.recovery.replaced')}</p>
        <RecoveryCodes codes={codes} />
      </Modal>
    );
  }
  return (
    <Modal open onClose={onClose} title={title} description={mode === 'disable' ? t('sec.twoStep.offWarn') : t('sec.twoStep.newCodesHint')}>
      <form id="sec-pw-code" onSubmit={submit} className="space-y-4">
        <Field label={t('sec.password')}>
          {(id) => <Input id={id} type="password" dir="ltr" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        <Field label={recovery ? t('sec.recoveryCode') : t('sec.code')} error={error}>
          {(id) => <CodeInput id={id} value={code} onChange={setCode} recovery={recovery} invalid={!!error} />}
        </Field>
        <button type="button" className="text-sm font-medium text-turtle-700 hover:underline dark:text-turtle-400" onClick={() => { setRecovery((r) => !r); setCode(''); }}>
          {recovery ? t('sec.login.useApp') : t('sec.login.useRecovery')}
        </button>
        <div className="flex justify-end gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">
          <Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button>
          <Button type="submit" variant={mode === 'disable' ? 'danger' : 'primary'} loading={m.isPending}>{title}</Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- sessions

export function SessionRow({ s, action }: { s: DeviceSession; action?: ReactNode }) {
  const { t } = useI18n();
  return (
    <li className="flex items-start gap-3 py-3">
      <span className={cn('mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl', s.current ? 'bg-turtle-600 text-lime-300' : 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300')}>
        <DeviceIcon device={s.device} className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink-900 dark:text-white">
          <span dir="ltr">{deviceLabel(s)}</span>
          {s.current && <Badge tone="success">{t('sec.sessions.thisDevice')}</Badge>}
          {s.twoFactor && <Badge tone="info"><ShieldCheck className="h-3 w-3" />{t('sec.sessions.twoStep')}</Badge>}
        </p>
        <p className="mt-0.5 text-xs text-ink-500">
          {s.lastIp && <><span dir="ltr">{s.lastIp}</span> · </>}
          {s.current ? t('sec.sessions.activeNow') : t('sec.sessions.lastActive', { ago: ago(s.lastUsedAt) })}
        </p>
        <p className="text-xs text-ink-400">{t('sec.sessions.signedIn', { date: dateTime(s.createdAt) })}</p>
      </div>
      {action}
    </li>
  );
}

function SignedInDevices() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'sessions'], queryFn: () => api<{ sessions: DeviceSession[] }>('/security/sessions') });
  const [confirmAll, setConfirmAll] = useState(false);
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/security/sessions/${id}/revoke`, { method: 'POST' }),
    onSuccess: () => { toast.success(t('sec.sessions.revoked')); void qc.invalidateQueries({ queryKey: ['security', 'sessions'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const others = useMutation({
    mutationFn: () => api<{ revoked: number }>('/security/sessions/revoke-others', { method: 'POST' }),
    onSuccess: (r) => { toast.success(t('sec.sessions.othersDone', { n: num(r.revoked) })); setConfirmAll(false); void qc.invalidateQueries({ queryKey: ['security', 'sessions'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const list = q.data?.sessions ?? [];
  const otherCount = list.filter((s) => !s.current).length;
  return (
    <Card>
      <Header icon={<MonitorSmartphone />} title={t('sec.sessions.title')} subtitle={t('sec.sessions.subtitle')} />
      {q.isLoading ? <Skeleton className="h-24" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <ul className="divide-y divide-ink-100 dark:divide-ink-800">
            {list.map((s) => (
              <SessionRow
                key={s.id}
                s={s}
                action={!s.current && (
                  <Button size="sm" variant="ghost" className="shrink-0" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>{t('sec.sessions.signOut')}</Button>
                )}
              />
            ))}
          </ul>
          {otherCount > 0 ? (
            <Button className="mt-3" variant="outline" icon={<LogOut className="h-4 w-4" />} onClick={() => setConfirmAll(true)}>{otherCount === 1 ? t('sec.sessions.signOutOther') : t('sec.sessions.signOutOthers', { n: num(otherCount) })}</Button>
          ) : (
            <p className="mt-2 text-sm text-ink-500">{t('sec.sessions.onlyThis')}</p>
          )}
        </>
      )}
      <ConfirmDialog open={confirmAll} onClose={() => setConfirmAll(false)} onConfirm={() => others.mutate()} loading={others.isPending} danger title={t('sec.sessions.confirmTitle')} description={t('sec.sessions.confirmBody')} confirmLabel={otherCount === 1 ? t('sec.sessions.signOutOther') : t('sec.sessions.signOutOthers', { n: num(otherCount) })} />
    </Card>
  );
}
