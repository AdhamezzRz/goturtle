import { useCallback, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, KeyRound, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { num } from '@/lib/format';
import { api, ApiError, sessionStore } from '@/lib/api';
import type { Me } from '@/lib/auth';
import { useI18n } from '@/i18n';
import { Button, Field } from '@/components/ui';
import type { LoginChallenge, SessionTokens, TwoFactorSetup } from '../api';
import { CodeInput, codeReady, RecoveryCodes, SetupKey, signInErrorMessage, Steps } from '../ui';
import '../i18n';

export type SignInResult = { user: Me; challenge?: undefined } | { challenge: LoginChallenge; user?: undefined };

/**
 * Password step of the sign-in. Opens the session directly, or returns the
 * two-step challenge when the account has (or must set up) an authenticator.
 */
export function useSecureSignIn() {
  const qc = useQueryClient();
  const store = useCallback(
    (res: SessionTokens) => {
      sessionStore.setUser({ accessToken: res.accessToken, refreshToken: res.refreshToken, expiresAt: res.expiresAt });
      qc.setQueryData(['me'], res.user);
      return res.user;
    },
    [qc],
  );
  const signIn = useCallback(
    async (identifier: string, password: string): Promise<SignInResult> => {
      const res = await api<SessionTokens | LoginChallenge>('/auth/login', { method: 'POST', body: { identifier, password }, auth: 'none' });
      if ('twoFactorRequired' in res && res.twoFactorRequired) return { challenge: res };
      return { user: store(res as SessionTokens) };
    },
    [store],
  );
  return { signIn, store };
}

export { signInErrorMessage };

/** Second step of the sign-in, in place of the password form. Keeps the login page's look. */
export function TwoStepLoginStep({ challenge, onSignedIn, onBack }: { challenge: LoginChallenge; onSignedIn: (user: Me) => void; onBack: () => void }) {
  return challenge.setupRequired ? <RequiredSetup challenge={challenge} onSignedIn={onSignedIn} onBack={onBack} /> : <EnterCode challenge={challenge} onSignedIn={onSignedIn} onBack={onBack} />;
}

function BackLink({ onBack }: { onBack: () => void }) {
  const { t, dir } = useI18n();
  const Arrow = dir === 'rtl' ? ArrowRight : ArrowLeft;
  return (
    <button type="button" onClick={onBack} className="mt-6 inline-flex items-center gap-1.5 text-sm font-medium text-turtle-700 hover:underline dark:text-turtle-400">
      <Arrow className="h-4 w-4" />{t('sec.login.back')}
    </button>
  );
}

function useExpiry(onBack: () => void) {
  const { t } = useI18n();
  return (err: unknown) => {
    if (err instanceof ApiError && err.code === 'TWO_FACTOR_CHALLENGE_EXPIRED') {
      toast.error(t('sec.login.expired'));
      onBack();
      return true;
    }
    return false;
  };
}

function EnterCode({ challenge, onSignedIn, onBack }: { challenge: LoginChallenge; onSignedIn: (user: Me) => void; onBack: () => void }) {
  const { t } = useI18n();
  const { store } = useSecureSignIn();
  const expired = useExpiry(onBack);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!codeReady(code, recovery)) return setError(recovery ? t('sec.err.recoveryFormat') : t('sec.err.codeFormat'));
    setBusy(true);
    setError(null);
    try {
      const res = await api<SessionTokens & { usedRecoveryCode: boolean; recoveryCodesLeft: number }>('/auth/two-factor/verify', { method: 'POST', body: { challengeToken: challenge.challengeToken, code }, auth: 'none' });
      if (res.usedRecoveryCode) toast.warning(t('sec.login.recoveryUsed', { n: num(res.recoveryCodesLeft) }), { duration: 10_000 });
      onSignedIn(store(res));
    } catch (err) {
      if (!expired(err)) {
        setError(signInErrorMessage(err));
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <span className="grid h-12 w-12 place-items-center rounded-2xl bg-turtle-600 text-lime-300"><ShieldCheck className="h-6 w-6" /></span>
      <h1 className="mt-5 font-display text-3xl font-bold">{t('sec.login.title')}</h1>
      <p className="mt-2 text-ink-500">{recovery ? t('sec.login.recoveryHint') : t('sec.login.codeHint')}</p>
      <form onSubmit={submit} className="mt-8 space-y-4">
        <Field label={recovery ? t('sec.recoveryCode') : t('sec.code')} error={error}>
          {(id) => <CodeInput id={id} value={code} onChange={(v) => { setCode(v); setError(null); }} recovery={recovery} autoFocus invalid={!!error} />}
        </Field>
        <Button type="submit" block size="lg" loading={busy} disabled={!codeReady(code, recovery)}>{t('sec.login.verify')}</Button>
      </form>
      <button type="button" onClick={() => { setRecovery((r) => !r); setCode(''); setError(null); }} className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium text-ink-600 hover:text-turtle-700 hover:underline dark:text-ink-300">
        <KeyRound className="h-4 w-4" />{recovery ? t('sec.login.useApp') : t('sec.login.useRecovery')}
      </button>
      <p className="mt-3 text-xs text-ink-400">{t('sec.login.lostPhone')}</p>
      <BackLink onBack={onBack} />
    </div>
  );
}

/** Policy requires two-step login and the account has none yet: set it up before the first session. */
function RequiredSetup({ challenge, onSignedIn, onBack }: { challenge: LoginChallenge; onSignedIn: (user: Me) => void; onBack: () => void }) {
  const { t } = useI18n();
  const { store } = useSecureSignIn();
  const expired = useExpiry(onBack);
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ session: SessionTokens; codes: string[] } | null>(null);

  const start = async () => {
    setBusy(true);
    try {
      setSetup(await api<TwoFactorSetup>('/auth/two-factor/setup', { method: 'POST', body: { challengeToken: challenge.challengeToken }, auth: 'none' }));
    } catch (err) {
      if (!expired(err)) toast.error(signInErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!codeReady(code)) return setError(t('sec.err.codeFormat'));
    setBusy(true);
    setError(null);
    try {
      const res = await api<SessionTokens & { recoveryCodes: string[] }>('/auth/two-factor/setup/confirm', { method: 'POST', body: { challengeToken: challenge.challengeToken, code }, auth: 'none' });
      setDone({ session: res, codes: res.recoveryCodes });
    } catch (err) {
      if (!expired(err)) {
        setError(signInErrorMessage(err));
        setCode('');
      }
    } finally {
      setBusy(false);
    }
  };

  const step = done ? 2 : setup ? 1 : 0;
  return (
    <div>
      <Steps step={step} labels={[t('sec.setup.step.app'), t('sec.setup.step.code'), t('sec.setup.step.codes')]} />
      {step === 0 && (
        <>
          <span className="grid h-12 w-12 place-items-center rounded-2xl bg-turtle-600 text-lime-300"><ShieldCheck className="h-6 w-6" /></span>
          <h1 className="mt-5 font-display text-3xl font-bold">{t('sec.login.requiredTitle')}</h1>
          <p className="mt-2 text-ink-500">{t('sec.login.requiredBody')}</p>
          <p className="mt-3 text-sm text-ink-500">{t('sec.setup.apps')}</p>
          <Button className="mt-8" block size="lg" loading={busy} onClick={start}>{t('sec.setup.start')}</Button>
        </>
      )}
      {step === 1 && setup && (
        <form onSubmit={confirm} className="space-y-5">
          <h1 className="font-display text-2xl font-bold">{t('sec.setup.scanTitle')}</h1>
          <SetupKey setup={setup} />
          <Field label={t('sec.setup.enterCode')} error={error}>
            {(id) => <CodeInput id={id} value={code} onChange={(v) => { setCode(v); setError(null); }} autoFocus invalid={!!error} />}
          </Field>
          <Button type="submit" block size="lg" loading={busy} disabled={!codeReady(code)}>{t('sec.setup.turnOn')}</Button>
        </form>
      )}
      {step === 2 && done && (
        <div className="space-y-5">
          <h1 className="font-display text-2xl font-bold">{t('sec.recovery.title')}</h1>
          <p className="text-sm text-ink-500">{t('sec.recovery.body')}</p>
          <RecoveryCodes codes={done.codes} />
          <Button block size="lg" onClick={() => onSignedIn(store(done.session))}>{t('sec.recovery.saved')}</Button>
        </div>
      )}
      {step < 2 && <BackLink onBack={onBack} />}
    </div>
  );
}
