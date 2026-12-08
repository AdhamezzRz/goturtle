import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Camera, CheckCircle2, ClipboardList, Lock, PackageOpen, RefreshCcw, Undo2, X } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { dateTime, money } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Field, Modal, Skeleton, Textarea } from '@/components/ui';
import { Panel, useCustomerSession } from '@/portals/customer/components';
import { EMPTY_PREFS, fieldOf, isEmptyPrefs, Ltr, PreferenceChips, PreferencesForm, preferencesBody, ReturnStatusBadge } from '../shared';
import type { CustomerReturns, PreferencesView, PreferenceValues, ReturnReason, ReturnType } from '../types';
import '../i18n';

/**
 * Tracking page mount point (v1.2 customer): delivery instructions before the
 * parcel leaves, and return / exchange requests once it is delivered. Both
 * need the verified customer session the page already asks for.
 */
export function TrackingCustomerCards({ tn, status, verified }: { tn: string; status: string; verified: boolean }) {
  const [session] = useCustomerSession();
  if (!verified || !session) return null;
  return (
    <>
      {status !== 'DELIVERED' && <PreferencesCard tn={tn} />}
      {status === 'DELIVERED' && <ReturnsCard tn={tn} />}
    </>
  );
}

const retryClient = (n: number, e: unknown) => !(e instanceof ApiError && e.status < 500) && n < 2;

// ---------------------------------------------------------------------------
//  Delivery instructions
// ---------------------------------------------------------------------------

function PreferencesCard({ tn }: { tn: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['track-prefs', tn], queryFn: () => api<PreferencesView>(`/track/${tn}/preferences`, { auth: 'customer' }), retry: retryClient });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PreferenceValues>(EMPTY_PREFS);
  const [remember, setRemember] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<keyof PreferenceValues, string>>>({});
  const save = useMutation({
    mutationFn: (v: PreferenceValues) => api<PreferencesView>(`/track/${tn}/preferences`, { method: 'PUT', auth: 'customer', body: { ...preferencesBody(v), remember } }),
    onSuccess: (view) => {
      qc.setQueryData(['track-prefs', tn], view);
      void qc.invalidateQueries({ queryKey: ['track', tn] });
      setOpen(false);
      toast.success(t('cx.prefs.saved'));
    },
    onError: (e) => {
      const f = fieldOf(e);
      if (f) setErrors({ [f]: errorMessage(e) });
      else toast.error(errorMessage(e));
    },
  });
  const v = q.data;
  if (q.isLoading) return <Skeleton className="h-32 w-full rounded-3xl" />;
  if (!v || !v.enabled || v.lockedReason === 'NOT_A_DELIVERY') return null;
  const has = !!v.preferences && !isEmptyPrefs(v.preferences);
  if (!v.canEdit && !has) return null;
  const start = (from: PreferenceValues | null) => {
    setDraft({ ...EMPTY_PREFS, ...(from ?? {}) });
    setErrors({});
    setOpen(true);
  };

  return (
    <Panel>
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300"><ClipboardList className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('cx.prefs.title')}</h2>
          <p className="text-sm text-ink-500">{has ? t('cx.prefs.hint') : t('cx.prefs.none')}</p>
        </div>
        {has && v.canEdit && <Button size="sm" variant="outline" onClick={() => start(v.preferences)}>{t('cx.prefs.edit')}</Button>}
      </div>
      {has && <div className="mt-3"><PreferenceChips p={v.preferences!} windows={v.windows} /></div>}
      {!v.canEdit ? (
        <p className="mt-3 flex items-start gap-2 rounded-2xl bg-ink-50 px-3 py-2 text-sm text-ink-600 dark:bg-ink-800/60 dark:text-ink-300"><Lock className="mt-0.5 h-4 w-4 shrink-0" />{t('cx.prefs.locked')}</p>
      ) : !has ? (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row">
          <Button size="lg" block onClick={() => start(null)}>{t('cx.prefs.add')}</Button>
          {v.remembered && (
            <Button size="lg" variant="outline" block icon={<RefreshCcw className="h-4 w-4" />} onClick={() => start(v.remembered!)}>{t('cx.prefs.remembered')}</Button>
          )}
        </div>
      ) : null}

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t('cx.prefs.title')}
        description={t('cx.prefs.hint')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>{t('action.cancel')}</Button>
            <Button loading={save.isPending} onClick={() => save.mutate(draft)}>{t('cx.prefs.save')}</Button>
          </>
        }
      >
        <PreferencesForm value={draft} onChange={(x) => { setDraft(x); setErrors({}); }} windows={v.windows} errors={errors} remember={{ checked: remember, onChange: setRemember }} />
      </Modal>
    </Panel>
  );
}

// ---------------------------------------------------------------------------
//  Returns and exchanges
// ---------------------------------------------------------------------------

function ReturnsCard({ tn }: { tn: string }) {
  const { t, locale } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['track-returns', tn], queryFn: () => api<CustomerReturns>(`/track/${tn}/returns`, { auth: 'customer' }), retry: retryClient });
  const [mode, setMode] = useState<ReturnType | null>(null);
  const cancel = useMutation({
    mutationFn: (id: string) => api<CustomerReturns>(`/track/${tn}/returns/${id}/cancel`, { method: 'POST', auth: 'customer' }),
    onSuccess: (v) => {
      qc.setQueryData(['track-returns', tn], v);
      toast.success(t('cx.ret.withdrawn'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const d = q.data;
  if (q.isLoading) return <Skeleton className="h-28 w-full rounded-3xl" />;
  if (!d || (!d.enabled && !d.requests.length)) return null;
  const quietReasons = ['NOT_DELIVERED', 'ALREADY_REQUESTED'];
  if (!d.eligible && !d.requests.length && d.reason && quietReasons.includes(d.reason)) return null;
  const deadline = d.deadline ? dateTime(d.deadline, { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  const fee = (type: ReturnType) => (d.fee ? (type === 'EXCHANGE' ? d.fee.exchangeCents : d.fee.returnCents) : 0);

  return (
    <Panel>
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"><PackageOpen className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-bold text-ink-900 dark:text-white">{t('cx.ret.title')}</h2>
          {d.eligible ? (
            <p className="text-sm text-ink-500">{t('cx.ret.hint', { date: deadline })} {d.policy.feePayer === 'BRAND' || !fee('RETURN') ? t('cx.ret.free') : t('cx.ret.fee', { fee: money(fee('RETURN')) })}</p>
          ) : d.reason && !quietReasons.includes(d.reason) ? (
            <p className="text-sm text-ink-500">{t(`cx.ret.block.${d.reason}`)}</p>
          ) : null}
        </div>
      </div>

      {d.requests.length > 0 && (
        <ul className="mt-4 space-y-2">
          {d.requests.map((r) => (
            <li key={r.id} className="rounded-2xl bg-ink-50 p-3 text-sm dark:bg-ink-800/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-ink-900 dark:text-white">{t(`cx.ret.type.${r.type}`)} · <Ltr className="font-mono text-xs">{r.code}</Ltr></span>
                <ReturnStatusBadge status={r.status} />
              </div>
              <p className="mt-1 text-ink-600 dark:text-ink-300">{t(`cx.ret.reason.${r.reason}`)}{r.note ? ` — ${r.note}` : ''}</p>
              {r.decisionNote && r.status !== 'CANCELLED' && <p className="mt-1 text-ink-600 dark:text-ink-300">{t('cx.ret.storeSaid', { note: r.decisionNote })}</p>}
              {r.returnOrder && (
                <p className="mt-1.5 flex flex-wrap items-center gap-2 text-ink-600 dark:text-ink-300">
                  {t(r.type === 'EXCHANGE' ? 'cx.ret.replacement' : 'cx.ret.pickup')}
                  <Ltr className="font-mono text-xs font-semibold">{r.returnOrder.trackingNumber}</Ltr>
                  <span className="text-xs">· {r.returnOrder.statusLabel[locale]}</span>
                  <Link to={`/t/${r.returnOrder.trackingNumber}`} className="text-xs font-semibold text-turtle-700 underline-offset-2 hover:underline dark:text-turtle-400">{t('cx.ret.trackIt')}</Link>
                </p>
              )}
              {r.status === 'REQUESTED' && (
                <Button size="xs" variant="ghost" className="mt-1 text-red-600 dark:text-red-400" icon={<X className="h-3.5 w-3.5" />} loading={cancel.isPending && cancel.variables === r.id} onClick={() => cancel.mutate(r.id)}>{t('cx.ret.withdraw')}</Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {d.eligible && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          <Button size="lg" icon={<Undo2 className="h-5 w-5" />} onClick={() => setMode('RETURN')}>{t('cx.ret.startReturn')}</Button>
          {d.policy.exchangeAllowed && <Button size="lg" variant="outline" icon={<RefreshCcw className="h-5 w-5" />} onClick={() => setMode('EXCHANGE')}>{t('cx.ret.startExchange')}</Button>}
        </div>
      )}
      {mode && <RequestModal tn={tn} type={mode} d={d} fee={fee(mode)} onClose={() => setMode(null)} />}
    </Panel>
  );
}

function RequestModal({ tn, type, d, fee, onClose }: { tn: string; type: ReturnType; d: CustomerReturns; fee: number; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [reason, setReason] = useState<ReturnReason | null>(null);
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => setReason(null), [type]);
  const send = useMutation({
    mutationFn: () => api<CustomerReturns>(`/track/${tn}/returns`, { method: 'POST', auth: 'customer', body: { type, reason, note: note.trim() || undefined, photos: photos.length ? photos : undefined } }),
    onSuccess: (v) => {
      qc.setQueryData(['track-returns', tn], v);
      toast.success(v.requests[0]?.status === 'APPROVED' ? t('cx.ret.sentApproved') : t('cx.ret.sent'));
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const upload = async (file: File) => {
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await api<{ url: string }>('/files', { method: 'POST', body: form, auth: 'customer', query: { purpose: 'ticket_attachment' } });
      setPhotos((p) => [...p, res.url].slice(0, 4));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setUploading(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t(type === 'EXCHANGE' ? 'cx.ret.startExchange' : 'cx.ret.startReturn')}
      description={d.policy.feePayer === 'BRAND' || !fee ? t('cx.ret.free') : t('cx.ret.fee', { fee: money(fee) })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t('action.cancel')}</Button>
          <Button disabled={!reason || uploading} loading={send.isPending} onClick={() => send.mutate()}>{t('cx.ret.send')}</Button>
        </>
      }
    >
      <div className="space-y-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('cx.ret.why')}</legend>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup">
            {d.policy.reasons.map((r) => (
              <button
                key={r}
                type="button"
                role="radio"
                aria-checked={reason === r}
                onClick={() => setReason(r)}
                className={cn(
                  'flex min-h-[48px] items-center gap-2 rounded-xl px-3 text-start text-sm font-semibold ring-2 transition',
                  reason === r ? 'bg-turtle-600 text-white ring-turtle-600' : 'bg-white text-ink-700 ring-ink-100 hover:ring-ink-200 dark:bg-ink-800 dark:text-ink-100 dark:ring-ink-700',
                )}
              >
                {reason === r && <CheckCircle2 className="h-4 w-4 shrink-0" />}
                {t(`cx.ret.reason.${r}`)}
              </button>
            ))}
          </div>
        </fieldset>
        <Field label={t('cx.ret.note')}>
          {(id) => <Textarea id={id} rows={3} maxLength={1000} value={note} placeholder={t('cx.ret.notePh')} onChange={(e) => setNote(e.target.value)} />}
        </Field>
        <div>
          <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('cx.ret.photos')}</p>
          <div className="flex flex-wrap gap-2">
            {photos.map((p) => (
              <span key={p} className="relative">
                <img src={p} alt="" className="h-16 w-16 rounded-xl object-cover ring-1 ring-ink-100 dark:ring-ink-700" />
                <button type="button" aria-label={t('cx.remove')} onClick={() => setPhotos((x) => x.filter((y) => y !== p))} className="absolute -end-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full bg-ink-900 text-white shadow"><X className="h-3.5 w-3.5" /></button>
              </span>
            ))}
            {photos.length < 4 && (
              <Button variant="outline" className="h-16" icon={<Camera className="h-4 w-4" />} loading={uploading} onClick={() => fileRef.current?.click()}>{t('cx.ret.addPhoto')}</Button>
            )}
            <input ref={fileRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = ''; }} />
          </div>
        </div>
      </div>
    </Modal>
  );
}
