import { useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, LogOut, Search, ShieldCheck, ShieldOff, Unlock, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { ago, dateTime, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, Drawer, EmptyState, ErrorState, Input, Pagination, Skeleton, type Column } from '@/components/ui';
import type { AdminSession, FailedAttempt, LockRow, PersonRef, UserSecurity } from '../api';
import { SessionRow } from '../account/AccountSecurity';
import { DeviceIcon, deviceLabel } from '../ui';
import '../i18n';

/** Ops → Settings → Security → Sign-ins: locks, failed sign-ins, every open session, one user's security. */
export function SignInsPanel() {
  const [userId, setUserId] = useState<string | null>(null);
  return (
    <div className="space-y-5">
      <UserLookup onPick={setUserId} />
      <LocksCard onUser={setUserId} />
      <SessionsCard onUser={setUserId} />
      <UserDrawer userId={userId} onClose={() => setUserId(null)} />
    </div>
  );
}

function Person({ p, fallback, onUser }: { p: PersonRef | null; fallback?: string; onUser: (id: string) => void }) {
  const { t } = useI18n();
  if (!p) return <span dir="ltr" className="text-ink-600 dark:text-ink-300">{fallback ?? '—'}</span>;
  return (
    <button type="button" className="text-start hover:underline" onClick={() => onUser(p.id)}>
      <span className="block font-medium text-ink-900 dark:text-white">{p.name}</span>
      <span className="block text-xs text-ink-500">{t(`role.${p.role}`)} · <span dir="ltr">{p.phone}</span></span>
    </button>
  );
}

function UserLookup({ onPick }: { onPick: (id: string) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setTerm(q.trim()), 300);
    return () => clearTimeout(h);
  }, [q]);
  const res = useQuery({
    queryKey: ['security', 'user-lookup', term],
    queryFn: () => api<Paginated<PersonRef>>('/users', { query: { q: term, kind: 'all', pageSize: 6 } }),
    enabled: term.length >= 2,
  });
  return (
    <Card>
      <CardHeader title={t('sec.signins.lookup')} subtitle={t('sec.signins.lookupHint')} />
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('sec.signins.lookupPh')} leading={<Search className="h-4 w-4" />} aria-label={t('sec.signins.lookup')} />
      {term.length >= 2 && (
        <ul className="mt-2 divide-y divide-ink-100 dark:divide-ink-800">
          {res.isLoading && <li className="py-2"><Skeleton className="h-8" /></li>}
          {res.data?.data.length === 0 && <li className="py-2 text-sm text-ink-500">{t('sec.signins.noUser')}</li>}
          {res.data?.data.map((u) => (
            <li key={u.id}>
              <button type="button" onClick={() => onPick(u.id)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-start hover:bg-ink-50 dark:hover:bg-ink-800">
                <UserRound className="h-4 w-4 text-ink-400" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{u.name}</span>
                <span className="text-xs text-ink-500">{t(`role.${u.role}`)}</span>
                <span dir="ltr" className="hidden text-xs text-ink-400 sm:inline">{u.phone}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function LocksCard({ onUser }: { onUser: (id: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'lockouts'], queryFn: () => api<{ locks: LockRow[]; recentFailures: FailedAttempt[] }>('/security/lockouts'), refetchInterval: 30_000 });
  const unlock = useMutation({
    mutationFn: (id: string) => api(`/security/lockouts/${id}/unlock`, { method: 'POST' }),
    onSuccess: () => { toast.success(t('sec.signins.unlocked')); void qc.invalidateQueries({ queryKey: ['security'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const locks = q.data?.locks ?? [];
  const lockCols: Column<LockRow>[] = [
    { key: 'who', header: t('sec.col.who'), cell: (l) => <div className="flex items-start gap-2"><Badge tone={l.scope === 'IP' ? 'info' : 'neutral'}>{t(`sec.scope.${l.scope}`)}</Badge><Person p={l.user} fallback={l.label} onUser={onUser} /></div> },
    { key: 'failures', header: t('sec.col.failures'), cell: (l) => <span dir="ltr">{l.failures}</span>, align: 'center' },
    { key: 'state', header: t('sec.col.state'), cell: (l) => (l.locked ? <Badge tone="danger" dot>{t('sec.signins.lockedUntil', { time: dateTime(l.lockedUntil, { timeStyle: 'short' }) })}</Badge> : <Badge tone="warning">{t('sec.signins.counting')}</Badge>) },
    { key: 'last', header: t('sec.col.lastFailure'), cell: (l) => ago(l.lastFailureAt), hideBelow: 'md' },
    { key: 'act', header: '', align: 'end', cell: (l) => <Button size="sm" variant="outline" icon={<Unlock className="h-3.5 w-3.5" />} loading={unlock.isPending && unlock.variables === l.id} onClick={() => unlock.mutate(l.id)}>{t('sec.signins.unlock')}</Button> },
  ];
  const failCols: Column<FailedAttempt>[] = [
    { key: 'when', header: t('sec.col.when'), cell: (f) => <span title={dateTime(f.createdAt)}>{ago(f.createdAt)}</span> },
    { key: 'who', header: t('sec.col.who'), cell: (f) => <Person p={f.user} fallback={f.identifier} onUser={onUser} /> },
    { key: 'ip', header: t('sec.col.ip'), cell: (f) => <span dir="ltr">{f.ip ?? '—'}</span>, hideBelow: 'sm' },
    { key: 'reason', header: t('sec.col.reason'), cell: (f) => <Badge tone={f.reason === 'LOCKED' ? 'danger' : 'neutral'}>{t(`sec.reason.${f.reason ?? 'BAD_PASSWORD'}`)}</Badge> },
  ];
  return (
    <>
      <Card padded={false}>
        <div className="p-5 pb-0"><CardHeader title={<span className="inline-flex items-center gap-2"><Lock className="h-4 w-4" />{t('sec.signins.locks')}</span>} subtitle={t('sec.signins.locksHint')} /></div>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : locks.length === 0 && !q.isLoading ? (
          <EmptyState icon={<ShieldCheck />} title={t('sec.signins.noLocks')} className="py-8" />
        ) : (
          <div className="px-5 pb-5"><DataTable columns={lockCols} rows={locks} rowKey={(l) => l.id} loading={q.isLoading} dense /></div>
        )}
      </Card>
      <Card padded={false}>
        <div className="p-5 pb-0"><CardHeader title={t('sec.signins.failures')} subtitle={t('sec.signins.failuresHint')} /></div>
        <div className="px-5 pb-5">
          <DataTable columns={failCols} rows={q.data?.recentFailures} rowKey={(f) => f.id} loading={q.isLoading} dense empty={<EmptyState title={t('sec.signins.noFailures')} />} />
        </div>
      </Card>
    </>
  );
}

function SessionsCard({ onUser }: { onUser: (id: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => {
    const h = setTimeout(() => { setTerm(q.trim()); setPage(1); }, 300);
    return () => clearTimeout(h);
  }, [q]);
  const list = useQuery({
    queryKey: ['security', 'admin-sessions', term, page],
    queryFn: () => api<Paginated<AdminSession>>('/security/admin/sessions', { query: { q: term, page, pageSize: 15 } }),
    placeholderData: keepPreviousData,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/security/admin/sessions/${id}/revoke`, { method: 'POST' }),
    onSuccess: () => { toast.success(t('sec.sessions.revoked')); void qc.invalidateQueries({ queryKey: ['security'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const cols: Column<AdminSession>[] = [
    { key: 'user', header: t('sec.col.who'), cell: (s) => <Person p={s.user} onUser={onUser} /> },
    { key: 'device', header: t('sec.col.device'), cell: (s) => <span className="inline-flex items-center gap-2"><DeviceIcon device={s.device} className="h-4 w-4 text-ink-400" /><span dir="ltr">{deviceLabel(s)}</span>{s.twoFactor && <ShieldCheck className="h-3.5 w-3.5 text-turtle-600" aria-label={t('sec.sessions.twoStep')} />}</span> },
    { key: 'ip', header: t('sec.col.ip'), cell: (s) => <span dir="ltr">{s.lastIp ?? '—'}</span>, hideBelow: 'md' },
    { key: 'last', header: t('sec.col.lastActive'), cell: (s) => <span title={dateTime(s.lastUsedAt)}>{ago(s.lastUsedAt)}</span> },
    { key: 'since', header: t('sec.col.signedIn'), cell: (s) => dateTime(s.createdAt), hideBelow: 'lg' },
    { key: 'act', header: '', align: 'end', cell: (s) => <Button size="sm" variant="ghost" className="text-red-600" loading={revoke.isPending && revoke.variables === s.id} onClick={() => revoke.mutate(s.id)}>{t('sec.sessions.signOut')}</Button> },
  ];
  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-3">
        <div>
          <h3 className="text-base font-semibold text-ink-900 dark:text-ink-50">{t('sec.signins.sessions')}</h3>
          <p className="mt-0.5 text-sm text-ink-500">{t('sec.signins.sessionsHint')}</p>
        </div>
        <Input className="w-full sm:w-64" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('sec.signins.sessionsPh')} leading={<Search className="h-4 w-4" />} aria-label={t('sec.signins.sessionsPh')} />
      </div>
      <div className="px-5 pb-5">
        <DataTable
          columns={cols}
          rows={list.data?.data}
          rowKey={(s) => s.id}
          loading={list.isLoading}
          error={list.error}
          onRetry={() => list.refetch()}
          dense
          empty={<EmptyState title={t('sec.signins.noSessions')} />}
          mobileCard={(s) => (
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1 space-y-1">
                <Person p={s.user} onUser={onUser} />
                <p className="text-xs text-ink-500"><span dir="ltr">{deviceLabel(s)}</span> · <span dir="ltr">{s.lastIp ?? '—'}</span> · {ago(s.lastUsedAt)}</p>
              </div>
              <Button size="sm" variant="ghost" className="text-red-600" onClick={() => revoke.mutate(s.id)}>{t('sec.sessions.signOut')}</Button>
            </div>
          )}
          footer={list.data && list.data.meta.totalPages > 1 ? <Pagination page={page} totalPages={list.data.meta.totalPages} total={list.data.meta.total} onPage={setPage} /> : undefined}
        />
      </div>
    </Card>
  );
}

function UserDrawer({ userId, onClose }: { userId: string | null; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['security', 'user', userId], queryFn: () => api<UserSecurity>(`/security/users/${userId}`), enabled: !!userId });
  const [confirm, setConfirm] = useState<'reset' | 'all' | null>(null);
  const done = (msg: string) => { toast.success(msg); setConfirm(null); void qc.invalidateQueries({ queryKey: ['security'] }); };
  const reset = useMutation({ mutationFn: () => api(`/security/users/${userId}/two-factor/reset`, { method: 'POST' }), onSuccess: () => done(t('sec.user.resetDone')), onError: (e) => toast.error(errorMessage(e)) });
  const all = useMutation({ mutationFn: () => api<{ revoked: number }>(`/security/users/${userId}/sessions/revoke-all`, { method: 'POST' }), onSuccess: (r) => done(t('sec.sessions.othersDone', { n: num(r.revoked) })), onError: (e) => toast.error(errorMessage(e)) });
  const unlock = useMutation({ mutationFn: (id: string) => api(`/security/lockouts/${id}/unlock`, { method: 'POST' }), onSuccess: () => done(t('sec.signins.unlocked')), onError: (e) => toast.error(errorMessage(e)) });
  const u = q.data;
  return (
    <Drawer open={!!userId} onClose={onClose} title={u ? u.user.name : t('sec.user.title')}>
      {q.isLoading ? <Skeleton className="h-64" /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : u && (
        <div className="space-y-6">
          <p className="text-sm text-ink-500">{t(`role.${u.user.role}`)} · <span dir="ltr">{u.user.phone}</span></p>
          <section className="space-y-2">
            <h3 className="text-sm font-bold text-ink-900 dark:text-white">{t('sec.twoStep.title')}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={u.twoFactor.enabled ? 'success' : u.twoFactor.required ? 'danger' : 'neutral'} dot>{u.twoFactor.enabled ? t('sec.twoStep.on') : t('sec.twoStep.off')}</Badge>
              {u.twoFactor.enabled && <span className="text-xs text-ink-500">{t('sec.twoStep.codesLeft', { n: num(u.twoFactor.recoveryCodesLeft) })}</span>}
            </div>
            {u.twoFactor.enabled && <Button size="sm" variant="outline" icon={<ShieldOff className="h-4 w-4" />} onClick={() => setConfirm('reset')}>{t('sec.user.reset')}</Button>}
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-bold text-ink-900 dark:text-white">{t('sec.user.lock')}</h3>
            {u.lock?.locked ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="danger" dot>{t('sec.signins.lockedUntil', { time: dateTime(u.lock.lockedUntil, { timeStyle: 'short' }) })}</Badge>
                <Button size="sm" variant="outline" icon={<Unlock className="h-4 w-4" />} loading={unlock.isPending} onClick={() => unlock.mutate(u.lock!.id)}>{t('sec.signins.unlock')}</Button>
              </div>
            ) : <p className="text-sm text-ink-500">{u.lock?.failures ? t('sec.user.failures', { n: num(u.lock.failures) }) : t('sec.user.notLocked')}</p>}
          </section>
          <section>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-ink-900 dark:text-white">{t('sec.sessions.title')}</h3>
              {u.sessions.length > 0 && <Button size="sm" variant="danger" icon={<LogOut className="h-4 w-4" />} onClick={() => setConfirm('all')}>{t('sec.user.signOutAll')}</Button>}
            </div>
            {u.sessions.length === 0 ? <p className="mt-2 text-sm text-ink-500">{t('sec.user.noSessions')}</p> : (
              <ul className="divide-y divide-ink-100 dark:divide-ink-800">{u.sessions.map((s) => <SessionRow key={s.id} s={{ ...s, current: false }} />)}</ul>
            )}
          </section>
        </div>
      )}
      <ConfirmDialog open={confirm === 'reset'} onClose={() => setConfirm(null)} onConfirm={() => reset.mutate()} loading={reset.isPending} danger title={t('sec.user.reset')} description={t('sec.user.resetBody')} confirmLabel={t('sec.user.reset')} />
      <ConfirmDialog open={confirm === 'all'} onClose={() => setConfirm(null)} onConfirm={() => all.mutate()} loading={all.isPending} danger title={t('sec.user.signOutAll')} description={t('sec.user.signOutAllBody')} confirmLabel={t('sec.user.signOutAll')} />
    </Drawer>
  );
}
