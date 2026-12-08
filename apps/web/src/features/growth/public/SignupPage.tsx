import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Calculator, Lock, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Checkbox, EmptyState, Field, Input, PageLoader, Select } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { money, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { applicantToken, estimateStore, publicApi, PUB, referralFromUrl, type BrandApplicantView, type DocType } from '../api';
import { DocumentSlot, Panel, PhoneOtp, PublicShell, PublicTitle, Steps } from '../ui';
import { ReferralInput, useGrowthConfig, useOtp, useZoneOptions } from './shared';

const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;
const EMAIL_RULE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DRAFT_KEY = 'gt.signup.draft';

interface Draft {
  businessName: string; businessType: string; monthlyOrders: string; commercialRegNo: string; taxNumber: string;
  ownerName: string; email: string; phone: string; pickupAddress: string; pickupZoneId: string;
  documents: Partial<Record<DocType, { url: string; mimeType: string }>>;
}
const EMPTY: Draft = { businessName: '', businessType: '', monthlyOrders: '', commercialRegNo: '', taxNumber: '', ownerName: '', email: '', phone: '', pickupAddress: '', pickupZoneId: '', documents: {} };
const loadDraft = (): Draft => {
  try {
    return { ...EMPTY, ...(JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}') as Partial<Draft>) };
  } catch {
    return EMPTY;
  }
};

type Errors = Partial<Record<keyof Draft | 'password' | 'otp' | 'confirm', string>>;
/** Which step holds the field a server error is about. */
const ERROR_STEP: Record<string, number> = {
  TAX_NUMBER_TAKEN: 0, PHONE_TAKEN: 1, EMAIL_TAKEN: 1, APPLICATION_EXISTS: 1, INVALID_PHONE: 1, OTP_INVALID: 1, OTP_EXPIRED: 1, OTP_LOCKED: 1,
  INVALID_ZONE: 2, MISSING_DOCUMENTS: 3, DOCUMENT_NOT_FOUND: 3, DOCUMENT_REUSED: 3,
};

/** Public brand self-signup (/signup): business, owner & phone, pickup, KYC documents, review. */
export default function SignupPage() {
  const { t, dir, locale } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const config = useGrowthConfig();
  const zones = useZoneOptions();
  const [step, setStep] = useState(0);
  const [d, setD] = useState<Draft>(loadDraft);
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [referral, setReferral] = useState(() => referralFromUrl(params));
  const [errors, setErrors] = useState<Errors>({});
  const otpFlow = useOtp('brand-signup');
  const estimate = useMemo(() => estimateStore.get(), []);
  const Next = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;

  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(d));
    } catch {
      /* ignore */
    }
  }, [d]);
  // Coming from the calculator: start with its pickup area.
  useEffect(() => {
    const from = (location.state as { pickupZoneId?: string | null } | null)?.pickupZoneId ?? estimate?.pickupZoneId;
    if (from && !d.pickupZoneId) setD((v) => ({ ...v, pickupZoneId: from }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => window.scrollTo({ top: 0, behavior: 'smooth' }), [step]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setD((s) => ({ ...s, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined }));
  };

  const submit = useMutation({
    mutationFn: () =>
      publicApi<{ token: string; application: BrandApplicantView }>(`${PUB}/brand-applications`, {
        method: 'POST',
        body: {
          businessName: d.businessName.trim(), ownerName: d.ownerName.trim(), phone: d.phone, otp, email: d.email.trim(), password,
          businessType: d.businessType, monthlyOrders: d.monthlyOrders, pickupAddress: d.pickupAddress.trim(), pickupZoneId: d.pickupZoneId,
          commercialRegNo: d.commercialRegNo.trim() || undefined, taxNumber: d.taxNumber.trim() || undefined,
          documents: Object.entries(d.documents).map(([type, v]) => ({ type, url: v!.url })),
          referralCode: referral.trim() || undefined, locale,
          estimate: estimate ?? undefined,
        },
      }),
    onSuccess: (r) => {
      applicantToken.set('brand', r.token);
      estimateStore.set(null);
      try {
        sessionStorage.removeItem(DRAFT_KEY);
        sessionStorage.removeItem('gt.ref');
      } catch {
        /* ignore */
      }
      navigate('/signup/status', { replace: true, state: { justSubmitted: true } });
    },
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : '';
      if (code in ERROR_STEP) setStep(ERROR_STEP[code]);
      if (code.startsWith('OTP')) setErrors((x) => ({ ...x, otp: errorMessage(e) }));
      toast.error(errorMessage(e));
    },
  });

  if (config.isLoading) return <PageLoader />;
  if (config.data && !config.data.signupEnabled) {
    return (
      <PublicShell>
        <EmptyState className="py-24" title={t('growth.signup.closed')} description={t('growth.signup.closedBody')} action={<Link to="/"><Button variant="outline">{t('action.back')}</Button></Link>} />
      </PublicShell>
    );
  }
  const cfg = config.data;
  const steps = [t('growth.signup.step.business'), t('growth.signup.step.owner'), t('growth.signup.step.pickup'), t('growth.signup.step.docs'), t('growth.signup.step.review')];

  const validate = (s: number): Errors => {
    const e: Errors = {};
    if (s === 0) {
      if (d.businessName.trim().length < 2) e.businessName = t('growth.v.required');
      if (!d.businessType) e.businessType = t('growth.v.pick');
      if (!d.monthlyOrders) e.monthlyOrders = t('growth.v.pick');
      if (d.taxNumber.trim() && !/^[0-9][0-9-]{7,14}$/.test(d.taxNumber.trim())) e.taxNumber = t('growth.v.tax');
    }
    if (s === 1) {
      if (d.ownerName.trim().length < 2) e.ownerName = t('growth.v.required');
      if (!EMAIL_RULE.test(d.email.trim())) e.email = t('growth.v.email');
      if (!PASSWORD_RULE.test(password)) e.password = t('growth.v.password');
      if (!otpFlow.sentTo) e.otp = t('growth.v.otpFirst');
      else if (!/^\d{4,8}$/.test(otp)) e.otp = t('growth.v.otp');
    }
    if (s === 2) {
      if (d.pickupAddress.trim().length < 5) e.pickupAddress = t('growth.v.address');
      if (!d.pickupZoneId) e.pickupZoneId = t('growth.v.pick');
    }
    if (s === 3 && cfg) {
      const missing = cfg.brandDocuments.filter((type) => !d.documents[type]);
      if (missing.length) e.documents = t('growth.v.docs', { n: missing.length });
    }
    if (s === 4 && !confirm) e.confirm = t('growth.v.confirm');
    return e;
  };
  const goNext = (e?: FormEvent) => {
    e?.preventDefault();
    const found = validate(step);
    setErrors(found);
    if (Object.keys(found).length) return;
    if (step < 4) setStep(step + 1);
    else submit.mutate();
  };

  return (
    <PublicShell>
      <div className="grid gap-8 pt-4 sm:pt-8 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0">
          <PublicTitle kicker={t('growth.signup.kicker')} title={t('growth.signup.title')} body={t('growth.signup.body')} />
          <div className="mt-6"><Steps steps={steps} current={step} onPick={setStep} /></div>
          <p className="mt-2 text-xs font-semibold text-ink-500 sm:hidden">{t('growth.signup.stepOf', { n: step + 1, total: steps.length, name: steps[step] })}</p>

          <form onSubmit={goNext} noValidate>
            <Panel className="mt-5">
              {step === 0 && (
                <div className="space-y-4">
                  <Field label={t('growth.f.businessName')} required error={errors.businessName}>
                    {(id) => <Input id={id} value={d.businessName} maxLength={150} autoComplete="organization" onChange={(e) => set('businessName', e.target.value)} invalid={!!errors.businessName} />}
                  </Field>
                  <Field label={t('growth.f.businessType')} required error={errors.businessType}>
                    {(id) => <Select id={id} value={d.businessType} onChange={(e) => set('businessType', e.target.value)} placeholder={t('growth.f.choose')} options={(cfg?.businessTypes ?? []).map((b) => ({ value: b, label: t(`growth.business.${b}`) }))} />}
                  </Field>
                  <div>
                    <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.f.monthlyOrders')}<span className="ms-0.5 text-red-500">*</span></p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {(cfg?.volumeBuckets ?? []).map((b) => (
                        <button key={b} type="button" aria-pressed={d.monthlyOrders === b} onClick={() => set('monthlyOrders', b)} className={cn('rounded-xl border px-3 py-2.5 text-sm font-semibold transition', d.monthlyOrders === b ? 'border-turtle-600 bg-turtle-50 text-turtle-800 ring-1 ring-turtle-600 dark:bg-turtle-950 dark:text-turtle-200' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                          {t(`growth.volume.${b}`)}
                        </button>
                      ))}
                    </div>
                    {errors.monthlyOrders && <p className="mt-1 text-xs font-medium text-red-600">{errors.monthlyOrders}</p>}
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={t('growth.f.commercialRegNo')} hint={t('growth.f.optional')}>
                      {(id) => <Input id={id} className="ltr" value={d.commercialRegNo} maxLength={50} onChange={(e) => set('commercialRegNo', e.target.value)} />}
                    </Field>
                    <Field label={t('growth.f.taxNumber')} hint={t('growth.f.taxHint')} error={errors.taxNumber}>
                      {(id) => <Input id={id} className="ltr" inputMode="numeric" value={d.taxNumber} maxLength={20} placeholder="123-456-789" onChange={(e) => set('taxNumber', e.target.value)} invalid={!!errors.taxNumber} />}
                    </Field>
                  </div>
                </div>
              )}

              {step === 1 && (
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={t('growth.f.ownerName')} required error={errors.ownerName}>
                      {(id) => <Input id={id} value={d.ownerName} maxLength={120} autoComplete="name" onChange={(e) => set('ownerName', e.target.value)} invalid={!!errors.ownerName} />}
                    </Field>
                    <Field label={t('growth.f.email')} required error={errors.email}>
                      {(id) => <Input id={id} type="email" className="ltr" value={d.email} maxLength={191} autoComplete="email" onChange={(e) => set('email', e.target.value)} invalid={!!errors.email} />}
                    </Field>
                  </div>
                  <PhoneOtp
                    phone={d.phone}
                    onPhone={(v) => { set('phone', v); if (otpFlow.sentTo && v !== otpFlow.sentTo) otpFlow.reset(); }}
                    code={otp}
                    onCode={(v) => { setOtp(v); setErrors((e) => ({ ...e, otp: undefined })); }}
                    onSend={() => otpFlow.send(d.phone)}
                    sending={otpFlow.sending}
                    sent={!!otpFlow.sentTo}
                    devCode={otpFlow.devCode}
                    error={otpFlow.error ?? errors.otp}
                  />
                  <Field label={t('growth.f.password')} required hint={t('growth.f.passwordHint')} error={errors.password}>
                    {(id) => <Input id={id} type="password" value={password} autoComplete="new-password" maxLength={128} onChange={(e) => { setPassword(e.target.value); setErrors((x) => ({ ...x, password: undefined })); }} leading={<Lock className="h-4 w-4" />} invalid={!!errors.password} />}
                  </Field>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4">
                  <p className="text-sm text-ink-600 dark:text-ink-300">{t('growth.signup.pickupIntro')}</p>
                  <Field label={t('growth.f.pickupZone')} required error={errors.pickupZoneId}>
                    {(id) => <Select id={id} value={d.pickupZoneId} onChange={(e) => set('pickupZoneId', e.target.value)} placeholder={zones.isLoading ? t('common.loading') : t('growth.f.choose')} options={zones.options} />}
                  </Field>
                  <Field label={t('growth.f.pickupAddress')} required hint={t('growth.f.addressHint')} error={errors.pickupAddress}>
                    {(id) => <Input id={id} value={d.pickupAddress} maxLength={500} autoComplete="street-address" onChange={(e) => set('pickupAddress', e.target.value)} invalid={!!errors.pickupAddress} />}
                  </Field>
                </div>
              )}

              {step === 3 && cfg && (
                <div className="space-y-3">
                  <p className="text-sm text-ink-600 dark:text-ink-300">{t('growth.signup.docsIntro', { mb: cfg.maxDocumentMb })}</p>
                  {cfg.brandDocuments.map((type) => (
                    <DocumentSlot key={type} kind="brand" type={type} url={d.documents[type]?.url ?? null} mime={d.documents[type]?.mimeType} maxMb={cfg.maxDocumentMb} accept={cfg.documentMime}
                      onUploaded={(doc) => { setD((s) => ({ ...s, documents: { ...s.documents, [type]: doc } })); setErrors((e) => ({ ...e, documents: undefined })); }} />
                  ))}
                  {errors.documents && <p className="text-sm font-medium text-red-600">{errors.documents}</p>}
                  <p className="flex items-start gap-2 pt-1 text-xs text-ink-500"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-turtle-600" />{t('growth.signup.privacy')}</p>
                </div>
              )}

              {step === 4 && cfg && (
                <div className="space-y-5">
                  <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                    <Summary label={t('growth.f.businessName')} value={d.businessName} />
                    <Summary label={t('growth.f.businessType')} value={d.businessType ? t(`growth.business.${d.businessType}`) : '—'} />
                    <Summary label={t('growth.f.ownerName')} value={d.ownerName} />
                    <Summary label={t('growth.f.phone')} value={<span className="ltr">{d.phone}</span>} />
                    <Summary label={t('growth.f.email')} value={<span className="ltr">{d.email}</span>} />
                    <Summary label={t('growth.f.monthlyOrders')} value={d.monthlyOrders ? t(`growth.volume.${d.monthlyOrders}`) : '—'} />
                    <Summary label={t('growth.f.pickupZone')} value={zones.options.find((z) => z.value === d.pickupZoneId)?.label ?? '—'} />
                    <Summary label={t('growth.f.pickupAddress')} value={d.pickupAddress} />
                    <Summary label={t('growth.signup.step.docs')} value={t('growth.signup.docsCount', { n: Object.keys(d.documents).length, total: cfg.brandDocuments.length })} />
                  </dl>
                  <ReferralInput value={referral} onChange={setReferral} enabled={cfg.referralsEnabled} />
                  <Checkbox checked={confirm} onChange={(e) => { setConfirm(e.target.checked); setErrors((x) => ({ ...x, confirm: undefined })); }} label={t('growth.signup.confirm')} />
                  {errors.confirm && <p className="text-xs font-medium text-red-600">{errors.confirm}</p>}
                </div>
              )}

              <div className="mt-6 flex items-center justify-between gap-3 border-t border-ink-100 pt-4 dark:border-ink-800">
                {step > 0 ? <Button variant="ghost" icon={<Back className="h-4 w-4" />} onClick={() => setStep(step - 1)}>{t('action.back')}</Button> : <span />}
                <Button type="submit" size="lg" loading={submit.isPending} iconEnd={step < 4 ? <Next className="h-4 w-4" /> : undefined}>
                  {step < 4 ? t('action.next') : t('growth.signup.submit')}
                </Button>
              </div>
            </Panel>
          </form>
        </div>

        <aside className="space-y-4 lg:pt-28">
          {estimate && (
            <div className="rounded-3xl bg-turtle-600 p-5 text-white">
              <p className="flex items-center gap-2 text-sm text-white/80"><Calculator className="h-4 w-4" />{t('growth.signup.estimate')}</p>
              <p className="ltr mt-1 font-display text-3xl font-semibold text-lime-300">{money(estimate.totalFeesCents)}</p>
              <p className="mt-1 text-xs text-white/75">{t('growth.signup.estimateBody', { kg: num(estimate.weightGrams / 1000), cod: money(estimate.codAmountCents) })}</p>
            </div>
          )}
          <div className="rounded-3xl bg-white p-5 text-sm shadow-card ring-1 ring-ink-900/5 dark:bg-ink-900 dark:ring-white/10">
            <p className="font-semibold">{t('growth.signup.whatNext')}</p>
            <ol className="mt-3 space-y-2 text-ink-600 dark:text-ink-300">
              {[1, 2, 3].map((n) => <li key={n} className="flex gap-2"><span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-lime-300 text-[11px] font-bold text-turtle-900">{n}</span>{t(`growth.signup.next${n}`)}</li>)}
            </ol>
          </div>
          <p className="text-center text-sm text-ink-500">
            {t('growth.signup.already')} <Link to="/signup/status" className="font-semibold text-turtle-700 hover:underline dark:text-lime-300">{t('growth.signup.checkStatus')}</Link>
          </p>
          {!estimate && <p className="text-center text-sm text-ink-500"><Link to="/pricing" className="font-semibold text-turtle-700 hover:underline dark:text-lime-300">{t('growth.signup.seePrices')}</Link></p>}
        </aside>
      </div>
    </PublicShell>
  );
}

function Summary({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd className="truncate font-semibold text-ink-900 dark:text-white">{value || '—'}</dd>
    </div>
  );
}
