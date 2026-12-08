import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Lock, PackagePlus, Send, Trash2, X } from 'lucide-react';
import { api, ApiError } from '@/lib/api';
import { dateTime, num, phone } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, Field, IconButton, Input, Modal, PageLoader, Select, StatusBadge, Switch } from '@/components/ui';
import { Amount } from '@/features/money/ui';
import { Code, ExpState, localName, ScanBox, Stat } from '../ui';
import { ManifestRoute, vehicleBody, VehicleFields } from './TransfersPage';
import type { Bag, Manifest, ManifestItem } from '../types';
import '../i18n';

type Feedback = { code: string; ok: boolean; message: string; at: number } | null;
interface ScanResult { alreadyScanned?: boolean; order?: { trackingNumber: string }; bag?: { id: string; code: string } | null; result?: string; kind?: 'BAG' | 'ORDER'; manifest: Manifest }

/** Ops → Transfers → one manifest: load bags at the origin, dispatch, then receive and reconcile at the destination. */
export default function ManifestPage() {
  const { id = '' } = useParams();
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['linehaul', 'manifest', id], queryFn: () => api<Manifest>(`/linehaul/manifests/${id}`) });
  const [bagId, setBagId] = useState('');
  const [damaged, setDamaged] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [force, setForce] = useState<{ code: string; message: string } | null>(null);
  const [dialog, setDialog] = useState<'dispatch' | 'cancel' | 'complete' | null>(null);
  const [sealing, setSealing] = useState<Bag | null>(null);
  const [removing, setRemoving] = useState<ManifestItem | null>(null);
  const put = (m: Manifest) => { qc.setQueryData(['linehaul', 'manifest', id], m); void qc.invalidateQueries({ queryKey: ['linehaul', 'manifests'] }); void qc.invalidateQueries({ queryKey: ['linehaul', 'candidates'] }); void qc.invalidateQueries({ queryKey: ['linehaul', 'overview'] }); };
  const fail = (code: string, e: unknown) => { const message = errorMessage(e); setFeedback({ code, ok: false, message, at: Date.now() }); toast.error(message); };

  const scan = useMutation({
    mutationFn: (v: { code: string; force?: boolean }) => api<ScanResult>(`/linehaul/manifests/${id}/scan`, { method: 'POST', body: { code: v.code, bagId: bagId || undefined, force: v.force || undefined } }),
    onSuccess: (r, v) => {
      put(r.manifest);
      const tn = r.order?.trackingNumber ?? v.code;
      const message = r.alreadyScanned ? t('exp.tr.result.ALREADY_SCANNED', { tn }) : t('exp.tr.bagged', { tn, bag: r.bag?.code ?? '' });
      setFeedback({ code: v.code, ok: !r.alreadyScanned, message, at: Date.now() });
      if (r.bag && !bagId) setBagId(r.bag.id);
    },
    onError: (e, v) => {
      if (e instanceof ApiError && e.code === 'WRONG_DESTINATION' && !v.force) setForce({ code: v.code, message: errorMessage(e) });
      fail(v.code, e);
    },
  });
  const receive = useMutation({
    mutationFn: (code: string) => api<ScanResult>(`/linehaul/manifests/${id}/receive`, { method: 'POST', body: { code, damaged: damaged || undefined } }),
    onSuccess: (r, code) => {
      put(r.manifest);
      const tn = r.kind === 'BAG' ? r.bag?.code ?? code : r.order?.trackingNumber ?? code;
      const result = r.result ?? 'RECEIVED';
      const message = t(`exp.tr.result.${result}`, { tn });
      setFeedback({ code, ok: result === 'RECEIVED' || result === 'BAG_RECEIVED', message, at: Date.now() });
      if (result === 'EXTRA' || result === 'DAMAGED') toast.warning(message);
      if (damaged) setDamaged(false);
    },
    onError: (e, code) => fail(code, e),
  });
  const action = useMutation({
    mutationFn: (v: { path: string; body?: unknown; method?: 'POST' | 'DELETE' }) => api<Manifest>(`/linehaul/manifests/${id}/${v.path}`, { method: v.method ?? 'POST', body: v.body ?? {} }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const run = (path: string, ok: string, body?: unknown, method?: 'POST' | 'DELETE') =>
    action.mutate({ path, body, method }, { onSuccess: () => { toast.success(ok); setDialog(null); setSealing(null); setRemoving(null); void qc.invalidateQueries({ queryKey: ['linehaul'] }); } });

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const m = q.data;
  const bags = m.bags ?? [];
  const openBags = bags.filter((b) => b.status === 'OPEN');
  const loading = m.status === 'OPEN';
  const arriving = m.status === 'IN_TRANSIT' || m.status === 'RECEIVING';

  return (
    <div className="space-y-5">
      <Link to="/ops/transfers" className="inline-flex items-center gap-1.5 text-sm text-ink-500 hover:text-ink-800 dark:hover:text-ink-200"><ArrowLeft className="h-4 w-4 rtl:rotate-180" />{t('exp.tr.title')}</Link>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <h1 className="flex flex-wrap items-center gap-2 font-display text-2xl font-bold"><Code className="text-2xl">{m.code}</Code><ExpState value={m.status} /></h1>
          <ManifestRoute m={m} />
          <p className="text-sm text-ink-500">
            {[m.vehicleType && t(`exp.tr.vehicle.${m.vehicleType}`), m.vehiclePlate, m.driverName, m.driverPhone && phone(m.driverPhone)].filter(Boolean).join(' · ') || '—'}
          </p>
          <p className="text-xs text-ink-500">
            {m.dispatchedAt && t('exp.tr.dispatchedAt', { at: dateTime(m.dispatchedAt) })}{m.arrivedAt && ` · ${t('exp.tr.arrivedAt', { at: dateTime(m.arrivedAt) })}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {loading && <Button variant="outline" onClick={() => setDialog('cancel')}>{t('exp.tr.cancel')}</Button>}
          {loading && <Button icon={<Send className="h-4 w-4" />} disabled={!m.ordersCount} onClick={() => setDialog('dispatch')}>{t('exp.tr.dispatch')}</Button>}
          {arriving && <Button onClick={() => setDialog('complete')}>{t('exp.tr.complete')}</Button>}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        <Stat label={t('exp.tr.bagsLabel')} value={num(m.bagsCount)} />
        <Stat label={t('exp.col.parcels')} value={num(m.ordersCount)} />
        <Stat label={t('exp.st.RECEIVED')} value={num(m.receivedCount)} tone={m.receivedCount ? 'success' : undefined} />
        <Stat label={t('exp.st.MISSING')} value={num(m.missingCount)} tone={m.missingCount ? 'danger' : undefined} />
        <Stat label={t('exp.st.EXTRA')} value={num(m.extraCount)} tone={m.extraCount ? 'warning' : undefined} />
        <Stat label={t('exp.st.DAMAGED')} value={num(m.damagedCount)} tone={m.damagedCount ? 'danger' : undefined} />
      </div>

      {loading && (
        <Card>
          <CardHeader title={t('exp.tr.bagIn')} actions={<Button size="sm" variant="outline" icon={<PackagePlus className="h-4 w-4" />} loading={action.isPending && action.variables?.path === 'bags'} onClick={() => action.mutate({ path: 'bags' }, { onSuccess: (r) => { const b = (r as unknown as Bag); if (b?.id) setBagId(b.id); void qc.invalidateQueries({ queryKey: ['linehaul', 'manifest', id] }); } })}>{t('exp.tr.newBag')}</Button>} />
          <div className="space-y-3">
            <Select aria-label={t('exp.tr.targetBag')} value={bagId} onChange={(e) => setBagId(e.target.value)} options={[{ value: '', label: t('exp.tr.autoBag') }, ...openBags.map((b) => ({ value: b.id, label: `${b.code} · ${num(b.ordersCount)}` }))]} />
            <ScanBox continuous busy={scan.isPending} feedback={feedback} onCode={(code) => scan.mutate({ code })} placeholder={t('exp.tr.scanParcel')} />
            {feedback && <ScanLine f={feedback} />}
          </div>
        </Card>
      )}
      {arriving && (
        <Card>
          <CardHeader title={t('exp.tr.receiveIn')} subtitle={m.pending ? t('exp.tr.pending', { n: num(m.pending) }) : undefined} />
          <div className="space-y-3">
            <ScanBox continuous busy={receive.isPending} feedback={feedback} onCode={(code) => receive.mutate(code)} placeholder={t('exp.tr.scanBagOrParcel')} />
            <Switch checked={damaged} onChange={setDamaged} label={t('exp.tr.markDamaged')} />
            {feedback && <ScanLine f={feedback} />}
          </div>
        </Card>
      )}

      {!bags.length ? (
        <Card><EmptyState icon={<PackagePlus className="h-6 w-6" />} title={t('exp.tr.noBags')} /></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {bags.map((b) => (
            <Card key={b.id} padded={false} className="min-w-0">
              <div className="flex items-center justify-between gap-3 border-b border-ink-100 px-4 py-3 dark:border-ink-800">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <Code>{b.code}</Code><ExpState value={b.status} />
                  {b.sealNumber && <span className="inline-flex items-center gap-1 text-xs text-ink-500"><Lock className="h-3 w-3" /><Code className="text-xs">{b.sealNumber}</Code></span>}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-sm tabular-nums text-ink-500">{num(b.items.length)}</span>
                  {loading && b.status === 'OPEN' && b.items.length > 0 && <Button size="xs" variant="outline" icon={<Lock className="h-3.5 w-3.5" />} onClick={() => setSealing(b)}>{t('exp.tr.seal')}</Button>}
                </div>
              </div>
              <ItemList items={b.items} canRemove={loading} onRemove={setRemoving} />
            </Card>
          ))}
        </div>
      )}
      {!!m.extras?.length && (
        <Card padded={false}>
          <div className="border-b border-ink-100 px-4 py-3 font-display font-bold dark:border-ink-800">{t('exp.tr.extras')}</div>
          <ItemList items={m.extras} />
        </Card>
      )}

      <Modal open={dialog === 'dispatch'} onClose={() => setDialog(null)} title={t('exp.tr.dispatch')}
        footer={<><Button variant="outline" onClick={() => setDialog(null)}>{t('action.cancel')}</Button><DispatchButton m={m} loading={action.isPending} onGo={(body) => run('dispatch', t('exp.tr.dispatched'), body)} /></>}>
        <p className="text-sm text-ink-600 dark:text-ink-300">{t('exp.tr.dispatchConfirm', { code: m.code, n: num(m.ordersCount) })}</p>
      </Modal>
      <ConfirmDialog open={dialog === 'cancel'} onClose={() => setDialog(null)} danger loading={action.isPending} title={t('exp.tr.cancel')} description={t('exp.tr.cancelConfirm', { code: m.code })} onConfirm={() => run('cancel', t('exp.tr.cancelled'))} />
      <ConfirmDialog open={dialog === 'complete'} onClose={() => setDialog(null)} danger={!!m.pending} loading={action.isPending} title={t('exp.tr.complete')}
        description={m.pending ? t('exp.tr.completeConfirm', { n: num(m.pending), code: m.code }) : t('exp.tr.completeAll', { code: m.code })} onConfirm={() => run('complete', t('exp.tr.completed'))} />
      <ConfirmDialog open={!!removing} onClose={() => setRemoving(null)} loading={action.isPending} title={t('exp.tr.remove')} description={removing ? t('exp.tr.removeConfirm', { tn: removing.trackingNumber }) : ''}
        onConfirm={() => removing && run(`items/${removing.id}`, t('exp.tr.removed'), undefined, 'DELETE')} />
      {sealing && <SealModal bag={sealing} loading={action.isPending} onClose={() => setSealing(null)} onSeal={(sealNumber) => run(`bags/${sealing.id}/seal`, t('exp.tr.sealed', { code: sealing.code }), { sealNumber: sealNumber || undefined })} />}
      <ConfirmDialog open={!!force} onClose={() => setForce(null)} loading={scan.isPending} title={t('exp.tr.wrongDestForce')} description={force?.message ?? ''}
        onConfirm={() => { if (force) scan.mutate({ code: force.code, force: true }, { onSettled: () => setForce(null) }); }} />
    </div>
  );
}

function ScanLine({ f }: { f: NonNullable<Feedback> }) {
  return <p key={f.at} className={`rounded-xl px-3 py-2 text-sm font-medium ${f.ok ? 'bg-turtle-50 text-turtle-800 dark:bg-turtle-950 dark:text-turtle-200' : 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300'}`}>{f.message}</p>;
}

function ItemList({ items, canRemove, onRemove }: { items: ManifestItem[]; canRemove?: boolean; onRemove?: (i: ManifestItem) => void }) {
  const { t, locale } = useI18n();
  if (!items.length) return <p className="px-4 py-6 text-center text-sm text-ink-500">{t('exp.tr.bagEmpty')}</p>;
  return (
    <ul className="divide-y divide-ink-100 dark:divide-ink-800">
      {items.map((i) => (
        <li key={i.id} className="flex items-center gap-3 px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <Link to={`/ops/orders/${i.orderId}`} className="hover:underline"><Code>{i.trackingNumber}</Code></Link>
            <p className="truncate text-xs text-ink-500">{i.recipientName} · {localName(locale, i.zoneNameEn, i.zoneNameAr)}{i.brand ? ` · ${i.brand.name}` : ''}</p>
          </div>
          <div className="hidden shrink-0 sm:block"><Amount cents={i.codAmountCents} /></div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            {i.status === 'BAGGED' ? <StatusBadge status={i.orderStatus} /> : <ExpState value={i.status} />}
          </div>
          {canRemove && onRemove && <IconButton size="sm" variant="ghost" label={t('exp.tr.remove')} icon={<Trash2 className="h-4 w-4" />} onClick={() => onRemove(i)} />}
        </li>
      ))}
    </ul>
  );
}

function DispatchButton({ m, loading, onGo }: { m: Manifest; loading: boolean; onGo: (body: unknown) => void }) {
  const { t } = useI18n();
  const [details, setDetails] = useState(false);
  const [f, setF] = useState({ vehicleType: m.vehicleType ?? '', vehiclePlate: m.vehiclePlate ?? '', driverName: m.driverName ?? '', driverPhone: m.driverPhone ?? '' });
  if (details) {
    return (
      <Modal open onClose={() => setDetails(false)} title={t('exp.tr.dispatch')}
        footer={<><Button variant="outline" icon={<X className="h-4 w-4" />} onClick={() => setDetails(false)}>{t('action.cancel')}</Button><Button loading={loading} onClick={() => onGo(vehicleBody(f))}>{t('exp.tr.dispatch')}</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2"><VehicleFields f={f} setF={(p) => setF({ ...f, ...p })} /></div>
      </Modal>
    );
  }
  return (
    <>
      {!m.driverName && <Button variant="ghost" onClick={() => setDetails(true)}>{t('exp.tr.addDriver')}</Button>}
      <Button loading={loading} icon={<Send className="h-4 w-4" />} onClick={() => onGo({})}>{t('exp.tr.dispatch')}</Button>
    </>
  );
}

function SealModal({ bag, loading, onClose, onSeal }: { bag: Bag; loading: boolean; onClose: () => void; onSeal: (sealNumber: string) => void }) {
  const { t } = useI18n();
  const [seal, setSeal] = useState('');
  return (
    <Modal open onClose={onClose} size="sm" title={`${t('exp.tr.seal')} · ${bag.code}`}
      footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={loading} icon={<Lock className="h-4 w-4" />} onClick={() => onSeal(seal.trim())}>{t('exp.tr.seal')}</Button></>}>
      <p className="mb-3 text-sm text-ink-500">{t('exp.tr.sealHint', { n: num(bag.items.length) })}</p>
      <Field label={t('exp.tr.sealNumber')}>{(id) => <Input id={id} className="ltr font-mono uppercase" autoFocus maxLength={40} value={seal} onChange={(e) => setSeal(e.target.value)} />}</Field>
      <Badge className="mt-3">{t('exp.tr.sealOptional')}</Badge>
    </Modal>
  );
}
