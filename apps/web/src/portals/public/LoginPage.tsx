import { useState, type FormEvent } from 'react';
import type { CSSProperties } from 'react';
import { ARCH_CENTERLINE } from '@/components/brand/geometry';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { Lock, Phone, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { portalHome, useAuth } from '@/lib/auth';
import { registerDictionary, useI18n } from '@/i18n';
import { signInErrorMessage, TwoStepLoginStep, useSecureSignIn, type SignInResult } from '@/features/security/login/TwoStepLogin'; // v1.2 security
import { LoginGrowthLinks } from '@/features/growth/public/PublicLinks'; // v1.2 growth

registerDictionary({
  'login.pitch': { en: 'Ops · Brands · Heroes · Customers — one platform for every parcel in Cairo.', ar: 'العمليات · التجار · المناديب · العملاء — منصة واحدة لكل شحنة في القاهرة.' },
  'login.zones': { en: 'Zones', ar: 'منطقة' },
  'login.hubs': { en: 'Hubs', ar: 'مخازن' },
  'login.tracking': { en: 'Live tracking', ar: 'تتبع لحظي' },
});
import { Button, Card, Field, Input } from '@/components/ui';
import { Logo } from '@/components/layout/Brand';
import { LanguageToggle } from '@/components/layout/Controls';

const DEMO = [
  { label: 'Super admin', identifier: '01000000000', password: 'Admin@12345' },
  { label: 'Ops manager', identifier: '01000000001', password: 'Turtle@2026' },
  { label: 'Finance', identifier: '01000000004', password: 'Turtle@2026' },
  { label: 'Brand · Nile Threads', identifier: '01110000011', password: 'Turtle@2026' },
  { label: 'Hero · Ahmed', identifier: '01200000001', password: 'Turtle@2026' },
];

export default function LoginPage() {
  const { t, dir } = useI18n();
  const { me } = useAuth();
  const { signIn } = useSecureSignIn(); // v1.2 security: password step may return a two-step challenge
  const [challenge, setChallenge] = useState<SignInResult['challenge']>(undefined);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const showDemo = import.meta.env.DEV || window.location.hostname.includes('demo') || params.has('demo');

  if (me) return <Navigate to={params.get('next') || portalHome(me.portal)} replace />;

  const go = (user: { portal: Parameters<typeof portalHome>[0] }) => {
    const next = params.get('next');
    navigate(next && next.startsWith(`/${user.portal}`) ? next : portalHome(user.portal), { replace: true });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await signIn(identifier, password);
      if (res.challenge) {
        setPassword('');
        setChallenge(res.challenge);
      } else go(res.user);
    } catch (err) {
      toast.error(signInErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-turtle-600 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        {/* Brand book p.5: deep green, lime wordmark. The arch draws itself behind the copy. */}
        <svg viewBox="0 0 200 200" className="pointer-events-none absolute -bottom-24 -end-24 h-[34rem] w-[34rem]" fill="none" aria-hidden>
          <path d={ARCH_CENTERLINE} pathLength={1} stroke="#DBE64C" strokeOpacity={0.16} strokeWidth={24.87} strokeDasharray="1" className="animate-arch-in motion-reduce:animate-none" style={{ ['--arch-len' as string]: '1' } as CSSProperties} />
        </svg>
        <Logo light size="xl" className="relative z-10" />
        <div className="relative z-10 max-w-md">
          <h2 className="animate-rise font-display text-4xl font-semibold leading-tight tracking-tight">{t('app.tagline')}</h2>
          <p className="mt-4 animate-rise text-lg text-white/80 [animation-delay:120ms]">{t('login.pitch')}</p>
        </div>
        <div className="relative z-10 grid grid-cols-3 gap-3 text-sm">
          {[['25', t('login.zones')], ['4', t('login.hubs')], ['24/7', t('login.tracking')]].map(([v, l], i) => (
            <div key={l} className="animate-rise rounded-2xl bg-turtle-800/50 p-4 ring-1 ring-white/10 backdrop-blur" style={{ animationDelay: `${200 + i * 80}ms` }}>
              <p className="font-display text-3xl font-semibold text-lime-300">{v}</p>
              <p className="text-white/75">{l}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="flex flex-col">
        <div className="flex items-center justify-between p-5">
          <Link to="/" className="lg:invisible"><Logo /></Link>
          <LanguageToggle />
        </div>
        <div className="flex flex-1 items-center justify-center px-5 pb-12">
          <div className="w-full max-w-sm">
            {challenge ? <TwoStepLoginStep challenge={challenge} onSignedIn={go} onBack={() => setChallenge(undefined)} /> : <>
            <h1 className="font-display text-3xl font-bold">{t('auth.title')}</h1>
            <p className="mt-2 text-ink-500">{t('auth.subtitle')}</p>
            <form onSubmit={submit} className="mt-8 space-y-4">
              <Field label={t('auth.identifier')}>
                {(id) => <Input id={id} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" inputMode="email" required leading={<Phone className="h-4 w-4" />} className="ltr" />}
              </Field>
              <Field label={t('auth.password')}>
                {(id) => <Input id={id} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required minLength={6} leading={<Lock className="h-4 w-4" />} />}
              </Field>
              <div className="flex justify-end">
                <Link to="/forgot-password" className="text-sm font-medium text-turtle-700 hover:underline">{t('auth.forgot')}</Link>
              </div>
              <Button type="submit" block size="lg" loading={busy}>{t('action.signIn')}</Button>
            </form>
            <p className="mt-6 text-center text-sm text-ink-500">
              <Link to="/track" className="font-semibold text-turtle-700 hover:underline">{t('portal.customer')} {dir === 'rtl' ? '←' : '→'}</Link>
            </p>
            <LoginGrowthLinks /> {/* v1.2 growth */}
            {showDemo && (
              <Card className="mt-8 bg-cream dark:bg-ink-900">
                <p className="mb-3 flex items-center gap-2 text-sm font-semibold text-turtle-800 dark:text-turtle-300"><Sparkles className="h-4 w-4" />{t('auth.demo')}</p>
                <div className="grid gap-1.5">
                  {DEMO.map((d) => (
                    <button key={d.label} type="button" onClick={() => { setIdentifier(d.identifier); setPassword(d.password); }} className="flex items-center justify-between rounded-lg px-2 py-1.5 text-start text-sm hover:bg-white dark:hover:bg-ink-800">
                      <span className="font-medium">{d.label}</span>
                      <span className="ltr text-xs text-ink-500">{d.identifier}</span>
                    </button>
                  ))}
                </div>
              </Card>
            )}
            </>}
          </div>
        </div>
      </div>
    </div>
  );
}
