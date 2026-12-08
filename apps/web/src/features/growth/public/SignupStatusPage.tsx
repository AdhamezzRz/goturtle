import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, LogOut, Pencil, Phone, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button, Card, Field, Input, Modal, PageLoader, Select } from '@/components/ui';
import { usePollInterval } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { applicantToken, publicApi, PUB, type BrandApplicantView } from '../api';
import { ApplicantDocuments, ApplicationTimeline, Panel, PublicShell, StatusHero } from '../ui';
import { useGrowthConfig, useZoneOptions } from './shared';

const KEY = ['growth', 'applicant', 'brand'];

/** /signup/status — the applicant's limited view: decision, what to fix, documents, timeline. */
export default function SignupStatusPage() {
  const [token, setToken] = useState(() => applicantToken.get('brand'));
  const signOut = useCallback(() => {
    applicantToken.set('brand', null);
    setToken(null);
  }, []);
  if (!token) return <ApplicantLogin onSignedIn={setToken} />;
  return <Status onSignOut={signOut} />;
}

function ApplicantLogin({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => publicApi<{ token: string; application: BrandApplicantView }>(`${PUB}/brand-applications/login`, { method: 'POST', body: { phone, password } }),
    onSuccess: (r) => {
      applicantToken.set('brand', r.token);
      qc.setQueryData(KEY, r.application);
      onSignedIn(r.token);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };
  return (
    <PublicShell>
      <div className="mx-auto max-w-md pt-10">
        <Panel>
          <h1 className="font-display text-2xl font-semibold">{t('growth.status.loginTitle')}</h1>
          <p className="mt-1 text-sm text-ink-500">{t('growth.status.loginBody')}</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <Field label={t('growth.f.phone')}>
              {(id) => <Input id={id} className="ltr" inputMode="tel" autoComplete="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} leading={<Phone className="h-4 w-4" />} />}
            </Field>
            <Field label={t('growth.f.password')}>
              {(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} leading={<Lock className="h-4 w-4" />} />}
            </Field>
            <Button type="submit" block size="lg" loading={login.isPending}>{t('growth.status.open')}</Button>
          </form>
          <p className="mt-5 text-center text-sm text-ink-500">{t('growth.status.noApp')} <Link to="/signup" className="font-semibold text-turtle-700 hover:underline dark:text-lime-300">{t('growth.nav.signup')}</Link></p>
        </Panel>
      </div>
    </PublicShell>
  );
}

function Status({ onSignOut }: { onSignOut: () => void }) {
  const { t, pick } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const config = useGrowthConfig();
  const [editing, setEditing] = useState(false);
  const poll = usePollInterval(60_000);
  const me = useQuery({
    queryKey: KEY,
    queryFn: () => publicApi<BrandApplicantView>(`${PUB}/brand-applications/me`, { applicant: 'brand' }),
    refetchInterval: poll,
    retry: false,
  });
  const update = (app: BrandApplicantView) => qc.setQueryData(KEY, app);
  const replace = useMutation({
    mutationFn: (body: { type: string; url: string }) => publicApi<BrandApplicantView>(`${PUB}/brand-applications/me/documents`, { method: 'POST', body, applicant: 'brand' }),
    onSuccess: update,
  });
  const resubmit = useMutation({
    mutationFn: () => publicApi<BrandApplicantView>(`${PUB}/brand-applications/me/resubmit`, { method: 'POST', body: {}, applicant: 'brand' }),
    onSuccess: (a) => { update(a); toast.success(t('growth.status.resubmitted')); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // An expired session clears the stored token (see publicApi): show the sign-in form again.
  const expired = me.isError && !applicantToken.get('brand');
  useEffect(() => {
    if (expired) onSignOut();
  }, [expired, onSignOut]);

  if (expired) return null;
  if (me.isError) {
    return <PublicShell><Panel className="mx-auto mt-10 max-w-md text-center"><p className="text-sm text-red-600">{errorMessage(me.error)}</p><Button className="mt-4" variant="outline" onClick={() => me.refetch()}>{t('action.retry')}</Button></Panel></PublicShell>;
  }
  if (!me.data || !config.data) return <PageLoader />;
  const a = me.data;
  const cfg = config.data;
  const justSubmitted = (location.state as { justSubmitted?: boolean } | null)?.justSubmitted;

  return (
    <PublicShell>
      <div className="mx-auto max-w-3xl space-y-5 pt-4 sm:pt-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-ink-500">{t('growth.status.application')} <span className="ltr font-mono font-semibold text-ink-800 dark:text-ink-100">{a.code}</span></p>
            <h1 className="truncate font-display text-2xl font-semibold sm:text-3xl">{a.businessName}</h1>
          </div>
          <Button variant="ghost" size="sm" icon={<LogOut className="h-4 w-4" />} onClick={onSignOut}>{t('growth.status.signOut')}</Button>
        </div>

        {a.status === 'SUBMITTED' && (
          <StatusHero tone="wait" title={justSubmitted ? t('growth.status.submittedTitle') : t('growth.status.reviewTitle')} body={t('growth.status.reviewBody', { date: dateTime(a.submittedAt) })} />
        )}
        {a.status === 'CHANGES_REQUESTED' && (
          <StatusHero tone="action" title={t('growth.status.changesTitle')} body={<><p className="font-semibold">{a.decisionReason}</p><p className="mt-1">{t('growth.status.changesBody')}</p></>}>
            <div className="mt-4 flex flex-wrap gap-2">
              {a.canEdit && <Button variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(true)}>{t('growth.status.editDetails')}</Button>}
              <Button icon={<Send className="h-4 w-4" />} disabled={!a.canResubmit} loading={resubmit.isPending} onClick={() => resubmit.mutate()} className="!bg-turtle-700 hover:!bg-turtle-800">{t('growth.status.resubmit')}</Button>
            </div>
            {!a.canResubmit && <p className="mt-2 text-xs font-semibold">{t('growth.status.fixDocsFirst')}</p>}
          </StatusHero>
        )}
        {a.status === 'APPROVED' && (
          <StatusHero tone="good" title={t('growth.status.approvedTitle')} body={t('growth.status.approvedBody')}>
            <Button className="mt-4 !bg-lime-300 !text-turtle-950 hover:!bg-lime-200" onClick={() => navigate('/login')}>{t('growth.status.goLogin')}</Button>
          </StatusHero>
        )}
        {a.status === 'REJECTED' && (
          <StatusHero tone="bad" title={t('growth.status.rejectedTitle')} body={<><p>{a.decisionReason}</p><p className="mt-1 opacity-80">{t('growth.status.rejectedBody')}</p></>}>
            <Button variant="outline" className="mt-4" onClick={() => { onSignOut(); navigate('/signup'); }}>{t('growth.status.applyAgain')}</Button>
          </StatusHero>
        )}

        <Panel>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-semibold">{t('growth.status.documents')}</h2>
            {a.rejectedDocuments.length > 0 && <Badge tone="danger">{t('growth.status.docsRejected', { n: a.rejectedDocuments.length })}</Badge>}
          </div>
          <ApplicantDocuments
            kind="brand" docs={a.documents} required={a.requiredDocuments} canUpload={a.canUpload} maxMb={cfg.maxDocumentMb} accept={cfg.documentMime}
            onReplace={(type, url) => replace.mutateAsync({ type, url })}
          />
        </Panel>

        <Panel>
          <h2 className="mb-4 font-display text-lg font-semibold">{t('growth.status.details')}</h2>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            {[
              [t('growth.f.ownerName'), a.ownerName],
              [t('growth.f.phone'), <span key="p" className="ltr">{a.phone}</span>],
              [t('growth.f.email'), <span key="e" className="ltr">{a.email}</span>],
              [t('growth.f.businessType'), t(`growth.business.${a.businessType}`)],
              [t('growth.f.monthlyOrders'), t(`growth.volume.${a.monthlyOrders}`)],
              [t('growth.f.pickupZone'), a.pickupZone ? pick(a.pickupZone, 'name') : '—'],
              [t('growth.f.pickupAddress'), a.pickupAddress],
              [t('growth.f.taxNumber'), a.taxNumber ?? '—'],
            ].map(([label, value], i) => (
              <div key={i} className="min-w-0"><dt className="text-xs text-ink-500">{label}</dt><dd className="break-words font-semibold">{value}</dd></div>
            ))}
          </dl>
        </Panel>

        <Card>
          <h2 className="mb-4 font-display text-lg font-semibold">{t('growth.status.history')}</h2>
          <ApplicationTimeline events={a.events} statusKey={(s) => t(`growth.brandStatus.${s}`)} />
        </Card>
      </div>
      {editing && <EditDetails app={a} onClose={() => setEditing(false)} onSaved={(x) => { update(x); setEditing(false); toast.success(t('growth.status.saved')); }} />}
    </PublicShell>
  );
}

function EditDetails({ app, onClose, onSaved }: { app: BrandApplicantView; onClose: () => void; onSaved: (a: BrandApplicantView) => void }) {
  const { t } = useI18n();
  const config = useGrowthConfig();
  const zones = useZoneOptions();
  const [v, setV] = useState({
    businessName: app.businessName, ownerName: app.ownerName, email: app.email, businessType: app.businessType, monthlyOrders: app.monthlyOrders,
    pickupAddress: app.pickupAddress, pickupZoneId: app.pickupZone?.id ?? '', commercialRegNo: app.commercialRegNo ?? '', taxNumber: app.taxNumber ?? '',
  });
  const save = useMutation({
    mutationFn: () => {
      const patch: Record<string, string> = {};
      const before: Record<string, string> = { businessName: app.businessName, ownerName: app.ownerName, email: app.email, businessType: app.businessType, monthlyOrders: app.monthlyOrders, pickupAddress: app.pickupAddress, pickupZoneId: app.pickupZone?.id ?? '', commercialRegNo: app.commercialRegNo ?? '', taxNumber: app.taxNumber ?? '' };
      for (const [k, val] of Object.entries(v)) if (val.trim() !== before[k]) patch[k] = val.trim();
      return publicApi<BrandApplicantView>(`${PUB}/brand-applications/me`, { method: 'PATCH', body: patch, applicant: 'brand' });
    },
    onSuccess: onSaved,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const f = (k: keyof typeof v) => ({ value: v[k], onChange: (e: { target: { value: string } }) => setV((s) => ({ ...s, [k]: e.target.value })) });
  return (
    <Modal open onClose={onClose} title={t('growth.status.editDetails')} size="lg" footer={<><Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button><Button loading={save.isPending} onClick={() => save.mutate()}>{t('action.save')}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('growth.f.businessName')}>{(id) => <Input id={id} maxLength={150} {...f('businessName')} />}</Field>
        <Field label={t('growth.f.ownerName')}>{(id) => <Input id={id} maxLength={120} {...f('ownerName')} />}</Field>
        <Field label={t('growth.f.email')}>{(id) => <Input id={id} type="email" className="ltr" maxLength={191} {...f('email')} />}</Field>
        <Field label={t('growth.f.businessType')}>{(id) => <Select id={id} {...f('businessType')} options={(config.data?.businessTypes ?? []).map((b) => ({ value: b, label: t(`growth.business.${b}`) }))} />}</Field>
        <Field label={t('growth.f.monthlyOrders')}>{(id) => <Select id={id} {...f('monthlyOrders')} options={(config.data?.volumeBuckets ?? []).map((b) => ({ value: b, label: t(`growth.volume.${b}`) }))} />}</Field>
        <Field label={t('growth.f.pickupZone')}>{(id) => <Select id={id} {...f('pickupZoneId')} options={zones.options} />}</Field>
        <Field label={t('growth.f.pickupAddress')} className="sm:col-span-2">{(id) => <Input id={id} maxLength={500} {...f('pickupAddress')} />}</Field>
        <Field label={t('growth.f.commercialRegNo')}>{(id) => <Input id={id} className="ltr" maxLength={50} {...f('commercialRegNo')} />}</Field>
        <Field label={t('growth.f.taxNumber')}>{(id) => <Input id={id} className="ltr" maxLength={20} {...f('taxNumber')} />}</Field>
      </div>
    </Modal>
  );
}
