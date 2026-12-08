import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Check, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button, Card, PageLoader } from '@/components/ui';
import { cn } from '@/lib/cn';
import { usePollInterval } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { applicantToken, HERO_PIPELINE, publicApi, PUB, type HeroApplicantView } from '../api';
import { TrainingPanel, type Fetcher } from '../training/TrainingPanel';
import { ApplicantDocuments, ApplicationTimeline, Panel, PhoneOtp, PublicShell, StatusHero } from '../ui';
import { useGrowthConfig, useOtp } from './shared';

const KEY = ['growth', 'applicant', 'hero'];

/** /join/status — hero applicant: where the application stands, documents, training. */
export default function JoinStatusPage() {
  const [token, setToken] = useState(() => applicantToken.get('hero'));
  const signOut = useCallback(() => {
    applicantToken.set('hero', null);
    setToken(null);
  }, []);
  if (!token) return <HeroApplicantLogin onSignedIn={setToken} />;
  return <Status onSignOut={signOut} />;
}

function HeroApplicantLogin({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const otpFlow = useOtp('hero-login');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const login = useMutation({
    mutationFn: () => publicApi<{ token: string; application: HeroApplicantView }>(`${PUB}/hero-applications/login`, { method: 'POST', body: { phone, otp: code } }),
    onSuccess: (r) => {
      applicantToken.set('hero', r.token);
      qc.setQueryData(KEY, r.application);
      onSignedIn(r.token);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (otpFlow.sentTo && code.length >= 4) login.mutate();
  };
  return (
    <PublicShell>
      <div className="mx-auto max-w-md pt-10">
        <Panel>
          <h1 className="font-display text-2xl font-semibold">{t('growth.status.heroLoginTitle')}</h1>
          <p className="mt-1 text-sm text-ink-500">{t('growth.status.heroLoginBody')}</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <PhoneOtp phone={phone} onPhone={setPhone} code={code} onCode={setCode} onSend={() => otpFlow.send(phone)} sending={otpFlow.sending} sent={!!otpFlow.sentTo} devCode={otpFlow.devCode} error={otpFlow.error} />
            <Button type="submit" block size="lg" disabled={!otpFlow.sentTo || code.length < 4} loading={login.isPending}>{t('growth.status.open')}</Button>
          </form>
          <p className="mt-5 text-center text-sm text-ink-500">{t('growth.status.noApp')} <Link to="/join" className="font-semibold text-turtle-700 hover:underline dark:text-lime-300">{t('growth.nav.join')}</Link></p>
        </Panel>
      </div>
    </PublicShell>
  );
}

const fetcher: Fetcher = (path, opts) => publicApi(path, { ...opts, applicant: 'hero' });

function Status({ onSignOut }: { onSignOut: () => void }) {
  const { t, pick } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const config = useGrowthConfig();
  const poll = usePollInterval(60_000);
  const me = useQuery({ queryKey: KEY, queryFn: () => publicApi<HeroApplicantView>(`${PUB}/hero-applications/me`, { applicant: 'hero' }), refetchInterval: poll, retry: false });
  const replace = useMutation({
    mutationFn: (body: { type: string; url: string }) => publicApi<HeroApplicantView>(`${PUB}/hero-applications/me/documents`, { method: 'POST', body, applicant: 'hero' }),
    onSuccess: (a) => qc.setQueryData(KEY, a),
  });
  const expired = me.isError && !applicantToken.get('hero');
  useEffect(() => {
    if (expired) onSignOut();
  }, [expired, onSignOut]);

  if (expired) return null;
  if (me.isError) return <PublicShell><Panel className="mx-auto mt-10 max-w-md text-center"><p className="text-sm text-red-600">{errorMessage(me.error)}</p><Button className="mt-4" variant="outline" onClick={() => me.refetch()}>{t('action.retry')}</Button></Panel></PublicShell>;
  if (!me.data || !config.data) return <PageLoader />;
  const a = me.data;
  const justSubmitted = (location.state as { justSubmitted?: boolean } | null)?.justSubmitted;
  const stageIndex = a.stage === 'ACTIVATED' ? HERO_PIPELINE.length : HERO_PIPELINE.indexOf(a.stage as never);
  const open = a.stage !== 'ACTIVATED' && a.stage !== 'REJECTED';

  return (
    <PublicShell>
      <div className="mx-auto max-w-3xl space-y-5 pt-4 sm:pt-8">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-ink-500">{t('growth.status.application')} <span className="ltr font-mono font-semibold text-ink-800 dark:text-ink-100">{a.code}</span></p>
            <h1 className="truncate font-display text-2xl font-semibold sm:text-3xl">{a.name}</h1>
          </div>
          <Button variant="ghost" size="sm" icon={<LogOut className="h-4 w-4" />} onClick={onSignOut}>{t('growth.status.signOut')}</Button>
        </div>

        {a.stage === 'ACTIVATED' ? (
          <StatusHero tone="good" title={t('growth.status.activatedTitle')} body={t('growth.status.activatedBody')}>
            <Button className="mt-4 !bg-lime-300 !text-turtle-950 hover:!bg-lime-200" onClick={() => navigate('/login')}>{t('growth.status.openHeroApp')}</Button>
          </StatusHero>
        ) : a.stage === 'REJECTED' ? (
          <StatusHero tone="bad" title={t('growth.status.rejectedTitle')} body={<><p>{a.rejectReason}</p><p className="mt-1 opacity-80">{t('growth.status.heroRejectedBody')}</p></>}>
            <Button variant="outline" className="mt-4" onClick={() => { onSignOut(); navigate('/join'); }}>{t('growth.status.applyAgain')}</Button>
          </StatusHero>
        ) : a.rejectedDocuments.length > 0 ? (
          <StatusHero tone="action" title={t('growth.status.heroFixTitle')} body={t('growth.status.heroFixBody')} />
        ) : (
          <StatusHero tone="wait" title={justSubmitted ? t('growth.status.submittedTitle') : t(`growth.heroStageTitle.${a.stage}`)} body={t(`growth.heroStageBody.${a.stage}`)}>
            {a.stage === 'INTERVIEW' && a.interviewAt && <p className="mt-3 inline-flex items-center gap-2 rounded-xl bg-white/15 px-3 py-2 text-sm font-semibold"><CalendarClock className="h-4 w-4" />{dateTime(a.interviewAt)}</p>}
          </StatusHero>
        )}

        {open && (
          <Panel>
            <ol className="grid grid-cols-5 gap-1.5">
              {[...HERO_PIPELINE, 'ACTIVATED' as const].map((s, i) => (
                <li key={s} className="min-w-0 text-center">
                  <span className={cn('mx-auto grid h-8 w-8 place-items-center rounded-full text-xs font-bold', i < stageIndex ? 'bg-turtle-600 text-white' : i === stageIndex ? 'bg-lime-300 text-turtle-950 ring-4 ring-lime-300/30' : 'bg-ink-100 text-ink-400 dark:bg-ink-800')}>
                    {i < stageIndex ? <Check className="h-4 w-4" /> : <span className="ltr">{i + 1}</span>}
                  </span>
                  <span className={cn('mt-1.5 block text-[11px] font-semibold leading-tight sm:text-xs', i === stageIndex ? 'text-ink-900 dark:text-white' : 'text-ink-500')}>{t(`growth.heroStage.${s}`)}</span>
                </li>
              ))}
            </ol>
          </Panel>
        )}

        {open && a.training.required && (
          <Panel>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold">{t('growth.status.training')}</h2>
              {a.training.passed ? <Badge tone="success" dot>{t('growth.train.passed')}</Badge> : <Badge tone="warning" dot>{t('growth.train.required')}</Badge>}
            </div>
            <p className="mb-4 text-sm text-ink-600 dark:text-ink-300">{t('growth.status.trainingBody')}</p>
            <TrainingPanel base={`${PUB}/hero-applications/me/training`} fetcher={fetcher} queryKey={['growth', 'applicant', 'training']} />
          </Panel>
        )}

        <Panel>
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-lg font-semibold">{t('growth.status.documents')}</h2>
            {a.rejectedDocuments.length > 0 && <Badge tone="danger">{t('growth.status.docsRejected', { n: a.rejectedDocuments.length })}</Badge>}
          </div>
          <ApplicantDocuments kind="hero" docs={a.documents} required={a.requiredDocuments} canUpload={a.canUpload} maxMb={config.data.maxDocumentMb} accept={config.data.documentMime} onReplace={(type, url) => replace.mutateAsync({ type, url })} />
          <p className="mt-4 text-sm text-ink-500">{t('growth.f.area')}: <span className="font-semibold text-ink-800 dark:text-ink-100">{a.zone ? pick(a.zone, 'name') : '—'}</span> · {t(`growth.vehicle.${a.vehicleType}`)}</p>
        </Panel>

        <Card>
          <h2 className="mb-4 font-display text-lg font-semibold">{t('growth.status.history')}</h2>
          <ApplicationTimeline events={a.events} statusKey={(s) => t(`growth.heroStage.${s}`)} />
        </Card>
      </div>
    </PublicShell>
  );
}
