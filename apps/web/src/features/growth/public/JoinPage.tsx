import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Bike, Car, Clock3, Footprints, Truck, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Checkbox, EmptyState, Field, Input, PageLoader, Select } from '@/components/ui';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { applicantToken, publicApi, PUB, referralFromUrl, type DocType, type HeroApplicantView } from '../api';
import { DocumentSlot, Panel, PhoneOtp, PublicShell, PublicTitle, Steps } from '../ui';
import { ReferralInput, useGrowthConfig, useOtp, useZoneOptions } from './shared';

const VEHICLE_ICON: Record<string, React.ReactNode> = {
  MOTORCYCLE: <Bike />, SCOOTER: <Bike />, BICYCLE: <Bike />, CAR: <Car />, VAN: <Truck />, ON_FOOT: <Footprints />,
};
const ERROR_STEP: Record<string, number> = {
  PHONE_TAKEN: 0, APPLICATION_EXISTS: 0, INVALID_PHONE: 0, INVALID_NATIONAL_ID: 0, NATIONAL_ID_TAKEN: 0, OTP_INVALID: 0, OTP_EXPIRED: 0, OTP_LOCKED: 0,
  INVALID_ZONE: 1, MISSING_DOCUMENTS: 2, DOCUMENT_NOT_FOUND: 2, DOCUMENT_REUSED: 2, DOCUMENT_NOT_NEEDED: 2,
};

/** Public hero recruitment (/join): who you are, where and how you deliver, documents, review. */
export default function JoinPage() {
  const { t, dir, locale } = useI18n();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const config = useGrowthConfig();
  const zones = useZoneOptions();
  const otpFlow = useOtp('hero-signup');
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [zoneId, setZoneId] = useState('');
  const [vehicle, setVehicle] = useState('MOTORCYCLE');
  const [docs, setDocs] = useState<Partial<Record<DocType, { url: string; mimeType: string }>>>({});
  const [referral, setReferral] = useState(() => referralFromUrl(params));
  const [confirm, setConfirm] = useState(false);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const Next = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  useEffect(() => window.scrollTo({ top: 0, behavior: 'smooth' }), [step]);

  const cfg = config.data;
  const required: DocType[] = !cfg ? [] : cfg.noLicenceVehicles.includes(vehicle) ? cfg.heroDocuments.filter((d) => d !== 'DRIVING_LICENSE' && d !== 'VEHICLE_LICENSE') : cfg.heroDocuments;

  const submit = useMutation({
    mutationFn: () =>
      publicApi<{ token: string; application: HeroApplicantView }>(`${PUB}/hero-applications`, {
        method: 'POST',
        body: {
          name: name.trim(), phone, otp, zoneId, vehicleType: vehicle, nationalId: nationalId.trim() || undefined,
          documents: required.filter((d) => docs[d]).map((type) => ({ type, url: docs[type]!.url })),
          referralCode: referral.trim() || undefined, locale,
        },
      }),
    onSuccess: (r) => {
      applicantToken.set('hero', r.token);
      try {
        sessionStorage.removeItem('gt.ref');
      } catch {
        /* ignore */
      }
      navigate('/join/status', { replace: true, state: { justSubmitted: true } });
    },
    onError: (e) => {
      const code = e instanceof ApiError ? e.code : '';
      if (code in ERROR_STEP) setStep(ERROR_STEP[code]);
      if (code.startsWith('OTP')) setErrors((x) => ({ ...x, otp: errorMessage(e) }));
      toast.error(errorMessage(e));
    },
  });

  if (config.isLoading) return <PageLoader />;
  if (cfg && !cfg.recruitmentEnabled) {
    return (
      <PublicShell>
        <EmptyState className="py-24" title={t('growth.join.closed')} description={t('growth.join.closedBody')} action={<Link to="/"><Button variant="outline">{t('action.back')}</Button></Link>} />
      </PublicShell>
    );
  }
  const steps = [t('growth.join.step.you'), t('growth.join.step.work'), t('growth.join.step.docs'), t('growth.join.step.review')];
  const validate = () => {
    const e: Record<string, string> = {};
    if (step === 0) {
      if (name.trim().length < 2) e.name = t('growth.v.required');
      if (nationalId.trim() && !/^[23]\d{13}$/.test(nationalId.trim())) e.nationalId = t('growth.v.nationalId');
      if (!otpFlow.sentTo) e.otp = t('growth.v.otpFirst');
      else if (!/^\d{4,8}$/.test(otp)) e.otp = t('growth.v.otp');
    }
    if (step === 1 && !zoneId) e.zoneId = t('growth.v.pick');
    if (step === 2) {
      const missing = required.filter((d) => !docs[d]);
      if (missing.length) e.documents = t('growth.v.docs', { n: missing.length });
    }
    if (step === 3 && !confirm) e.confirm = t('growth.v.confirm');
    return e;
  };
  const goNext = (ev?: FormEvent) => {
    ev?.preventDefault();
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length) return;
    if (step < 3) setStep(step + 1);
    else submit.mutate();
  };

  return (
    <PublicShell>
      <div className="grid gap-8 pt-4 sm:pt-8 lg:grid-cols-[1fr_22rem]">
        <div className="min-w-0">
          <PublicTitle kicker={t('growth.join.kicker')} title={t('growth.join.title')} body={t('growth.join.body')} />
          <div className="mt-6"><Steps steps={steps} current={step} onPick={setStep} /></div>
          <p className="mt-2 text-xs font-semibold text-ink-500 sm:hidden">{t('growth.signup.stepOf', { n: step + 1, total: steps.length, name: steps[step] })}</p>
          <form onSubmit={goNext} noValidate>
            <Panel className="mt-5">
              {step === 0 && (
                <div className="space-y-4">
                  <Field label={t('growth.f.fullName')} required error={errors.name}>
                    {(id) => <Input id={id} value={name} maxLength={120} autoComplete="name" onChange={(e) => setName(e.target.value)} invalid={!!errors.name} />}
                  </Field>
                  <PhoneOtp
                    phone={phone} onPhone={(v) => { setPhone(v); if (otpFlow.sentTo && v !== otpFlow.sentTo) otpFlow.reset(); }}
                    code={otp} onCode={(v) => { setOtp(v); setErrors((x) => ({ ...x, otp: undefined })); }}
                    onSend={() => otpFlow.send(phone)} sending={otpFlow.sending} sent={!!otpFlow.sentTo} devCode={otpFlow.devCode} error={otpFlow.error ?? errors.otp}
                  />
                  <Field label={t('growth.f.nationalId')} hint={t('growth.f.nationalIdHint')} error={errors.nationalId}>
                    {(id) => <Input id={id} className="ltr" inputMode="numeric" maxLength={14} value={nationalId} onChange={(e) => setNationalId(e.target.value.replace(/\D/g, ''))} invalid={!!errors.nationalId} />}
                  </Field>
                </div>
              )}
              {step === 1 && cfg && (
                <div className="space-y-5">
                  <Field label={t('growth.f.area')} required hint={t('growth.f.areaHint')} error={errors.zoneId}>
                    {(id) => <Select id={id} value={zoneId} onChange={(e) => setZoneId(e.target.value)} placeholder={zones.isLoading ? t('common.loading') : t('growth.f.choose')} options={zones.options} />}
                  </Field>
                  <div>
                    <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.f.vehicle')}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {cfg.vehicleTypes.map((v) => (
                        <button key={v} type="button" aria-pressed={vehicle === v} onClick={() => setVehicle(v)} className={cn('flex items-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition [&>svg]:h-5 [&>svg]:w-5', vehicle === v ? 'border-turtle-600 bg-turtle-50 text-turtle-800 ring-1 ring-turtle-600 dark:bg-turtle-950 dark:text-turtle-200' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}>
                          {VEHICLE_ICON[v]}{t(`growth.vehicle.${v}`)}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {step === 2 && cfg && (
                <div className="space-y-3">
                  <p className="text-sm text-ink-600 dark:text-ink-300">{t('growth.join.docsIntro', { mb: cfg.maxDocumentMb })}</p>
                  {required.map((type) => (
                    <DocumentSlot key={type} kind="hero" type={type} url={docs[type]?.url ?? null} mime={docs[type]?.mimeType} maxMb={cfg.maxDocumentMb} accept={cfg.documentMime}
                      onUploaded={(doc) => { setDocs((s) => ({ ...s, [type]: doc })); setErrors((e) => ({ ...e, documents: undefined })); }} />
                  ))}
                  {errors.documents && <p className="text-sm font-medium text-red-600">{errors.documents}</p>}
                </div>
              )}
              {step === 3 && cfg && (
                <div className="space-y-5">
                  <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                    {[
                      [t('growth.f.fullName'), name],
                      [t('growth.f.phone'), <span key="p" className="ltr">{phone}</span>],
                      [t('growth.f.area'), zones.options.find((z) => z.value === zoneId)?.label ?? '—'],
                      [t('growth.f.vehicle'), t(`growth.vehicle.${vehicle}`)],
                      [t('growth.join.step.docs'), t('growth.signup.docsCount', { n: required.filter((d) => docs[d]).length, total: required.length })],
                    ].map(([l, v], i) => <div key={i} className="min-w-0"><dt className="text-xs text-ink-500">{l}</dt><dd className="truncate font-semibold">{v}</dd></div>)}
                  </dl>
                  <ReferralInput value={referral} onChange={setReferral} enabled={cfg.referralsEnabled} />
                  <Checkbox checked={confirm} onChange={(e) => { setConfirm(e.target.checked); setErrors((x) => ({ ...x, confirm: undefined })); }} label={t('growth.join.confirm')} />
                  {errors.confirm && <p className="text-xs font-medium text-red-600">{errors.confirm}</p>}
                </div>
              )}
              <div className="mt-6 flex items-center justify-between gap-3 border-t border-ink-100 pt-4 dark:border-ink-800">
                {step > 0 ? <Button variant="ghost" icon={<Back className="h-4 w-4" />} onClick={() => setStep(step - 1)}>{t('action.back')}</Button> : <span />}
                <Button type="submit" size="lg" loading={submit.isPending} iconEnd={step < 3 ? <Next className="h-4 w-4" /> : undefined}>{step < 3 ? t('action.next') : t('growth.join.submit')}</Button>
              </div>
            </Panel>
          </form>
        </div>
        <aside className="space-y-4 lg:pt-28">
          <div className="rounded-3xl bg-ink-950 p-5 text-white">
            <p className="font-display text-lg font-semibold text-lime-300">{t('growth.join.why')}</p>
            <ul className="mt-3 space-y-3 text-sm text-white/85">
              <li className="flex gap-2.5"><Wallet className="h-5 w-5 shrink-0 text-lime-300" />{t('growth.join.why1')}</li>
              <li className="flex gap-2.5"><Clock3 className="h-5 w-5 shrink-0 text-lime-300" />{t('growth.join.why2')}</li>
              <li className="flex gap-2.5"><Bike className="h-5 w-5 shrink-0 text-lime-300" />{t('growth.join.why3')}</li>
            </ul>
          </div>
          <div className="rounded-3xl bg-white p-5 text-sm shadow-card ring-1 ring-ink-900/5 dark:bg-ink-900 dark:ring-white/10">
            <p className="font-semibold">{t('growth.join.steps')}</p>
            <ol className="mt-3 space-y-2 text-ink-600 dark:text-ink-300">
              {['APPLIED', 'DOCS_CHECKED', 'INTERVIEW', 'TRAINING', 'ACTIVATED'].map((s, i) => <li key={s} className="flex gap-2"><span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-lime-300 text-[11px] font-bold text-turtle-900">{i + 1}</span>{t(`growth.heroStage.${s}`)}</li>)}
            </ol>
          </div>
          <p className="text-center text-sm text-ink-500">{t('growth.join.already')} <Link to="/join/status" className="font-semibold text-turtle-700 hover:underline dark:text-lime-300">{t('growth.signup.checkStatus')}</Link></p>
        </aside>
      </div>
    </PublicShell>
  );
}
