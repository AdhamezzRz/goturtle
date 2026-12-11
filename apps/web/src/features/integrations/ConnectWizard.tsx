import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, CheckCircle2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Field, Input, Modal, Select, Switch } from '@/components/ui';
import { Segmented, useLocations } from '@/portals/brand/components/common';
import { PLATFORMS, PlatformLogo, cleanDomain, type CredKey } from './catalog';
import { Note, WebhookSetup } from './WebhookSetup';
import type { Connection, StoreProvider } from './types';
import './i18n';

const STEPS = ['access', 'defaults', 'finish'] as const;
const SERVICE_LEVELS = ['STANDARD', 'SAME_DAY', 'EXPRESS', 'SCHEDULED'];
const blankCreds: Record<CredKey, string> = { accessToken: '', authorizationToken: '', webhookSecret: '', consumerKey: '', consumerSecret: '', clientId: '', clientSecret: '' };

export function Stepper({ step, labels }: { step: number; labels: string[] }) {
  return (
    <ol className="flex items-center gap-2">
      {labels.map((label, i) => (
        <li key={label} className={cn('flex min-w-0 items-center gap-2', i < labels.length - 1 && 'flex-1')}>
          <span className={cn('grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold', i < step ? 'bg-turtle-600 text-white' : i === step ? 'bg-turtle-100 text-turtle-800 ring-2 ring-turtle-500 dark:bg-turtle-950 dark:text-turtle-200' : 'bg-ink-100 text-ink-500 dark:bg-ink-800')}>
            {i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <span className={cn('truncate text-sm', i === step ? 'font-semibold text-ink-900 dark:text-white' : 'hidden text-ink-500 sm:inline')}>{label}</span>
          {i < labels.length - 1 && <span className="h-px min-w-3 flex-1 bg-ink-200 dark:bg-ink-700" />}
        </li>
      ))}
    </ol>
  );
}

/**
 * Guided connect flow: where to find the store's keys → how its orders become
 * shipments → webhooks (one click or copy-paste) and a connection test.
 */
export function ConnectWizard({ provider, onClose }: { provider: StoreProvider | null; onClose: () => void }) {
  const { t, dir } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const locations = useLocations();
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState('');
  const [domain, setDomain] = useState('');
  const [creds, setCreds] = useState(blankCreds);
  const [touched, setTouched] = useState(false);
  const [defaults, setDefaults] = useState({ autoCreate: true, defaultServiceLevel: 'STANDARD', weight: '1', pickupLocationId: '', codGateways: 'Cash on Delivery (COD), cod' });
  const [created, setCreated] = useState<Connection | null>(null);
  const [testRes, setTestRes] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!provider) return;
    setStep(0);
    setMode(PLATFORMS[provider].modes[0].id);
    setDomain('');
    setCreds(blankCreds);
    setTouched(false);
    setCreated(null);
    setTestRes(null);
  }, [provider]);

  const create = useMutation({
    mutationFn: () => {
      const p = PLATFORMS[provider!];
      const fields = (p.modes.find((m) => m.id === mode) ?? p.modes[0]).fields;
      const credentials = Object.fromEntries(fields.filter((f) => creds[f.key].trim()).map((f) => [f.key, creds[f.key].trim()]));
      const settings = {
        autoCreate: defaults.autoCreate,
        defaultServiceLevel: defaults.defaultServiceLevel,
        defaultWeightGrams: Math.max(1, Math.round(Number(defaults.weight) * 1000) || 1000),
        pickupLocationId: defaults.pickupLocationId || null,
        ...(p.hasCodGateways ? { codGateways: defaults.codGateways.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      };
      return api<Connection>('/integrations', { method: 'POST', body: { provider, shopDomain: cleanDomain(domain), credentials, settings } });
    },
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ['integrations'] });
      setCreated(c);
      setStep(2);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: () => api<{ ok: boolean; message: string }>(`/integrations/${created!.id}/test`, { method: 'POST' }),
    onSuccess: setTestRes,
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!provider) return null;
  const p = PLATFORMS[provider];
  const fields = (p.modes.find((m) => m.id === mode) ?? p.modes[0]).fields;
  const activeMode = p.modes.find((m) => m.id === mode)?.id ?? p.modes[0].id;
  const domainOk = p.domain.test(cleanDomain(domain));
  const missing = fields.filter((f) => f.required && !creds[f.key].trim());
  const Next = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const Back = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const finish = () => {
    onClose();
    if (created) navigate(`/brand/integrations/connections/${created.id}`);
  };

  const footer =
    step === 0 ? (
      <>
        <Button variant="outline" onClick={onClose}>{t('action.cancel')}</Button>
        <Button iconEnd={<Next className="h-4 w-4" />} onClick={() => { setTouched(true); if (domainOk) setStep(1); }}>{t('action.next')}</Button>
      </>
    ) : step === 1 ? (
      <>
        <Button variant="outline" icon={<Back className="h-4 w-4" />} onClick={() => setStep(0)}>{t('action.back')}</Button>
        <Button loading={create.isPending} onClick={() => create.mutate()}>{t('integ.wizard.connect')}</Button>
      </>
    ) : (
      <Button onClick={finish}>{t('integ.wizard.open')}</Button>
    );

  return (
    <Modal open onClose={step === 2 ? finish : onClose} size="lg" title={<span className="flex items-center gap-3"><PlatformLogo provider={provider} size="sm" />{t('integ.wizard.title', { p: p.label })}</span>} footer={footer}>
      <div className="space-y-5">
        <Stepper step={step} labels={STEPS.map((s) => t(`integ.wizard.step.${s}`))} />

        {step === 0 && (
          <div className="space-y-4">
            {p.needsApp && <Note tone="warn">{t('integ.wizard.needsApp', { p: p.label })}</Note>}
            {p.modes.length > 1 && (
              <Segmented className="w-full" value={activeMode} onChange={setMode} options={p.modes.map((m) => ({ value: m.id, label: t(`integ.mode.${provider}.${m.id}`) }))} label={t('integ.wizard.modeLabel')} />
            )}
            <div className="rounded-xl bg-ink-50 p-3 dark:bg-ink-800/60">
              <p className="mb-2 text-sm font-semibold text-ink-800 dark:text-ink-100">{t('integ.wizard.whereKeys', { p: p.label })}</p>
              <ol className="list-decimal space-y-1.5 ps-5 text-sm text-ink-700 dark:text-ink-200">
                {Array.from({ length: p.accessSteps[activeMode] ?? 0 }, (_, i) => <li key={i}>{t(`integ.access.${provider}.${activeMode}.${i + 1}`)}</li>)}
              </ol>
            </div>
            <Field label={t('integ.field.store')} hint={t(`integ.field.storeHint.${provider}`)} required error={touched && !domainOk ? t(`integ.field.storeError.${provider === 'SHOPIFY' ? 'SHOPIFY' : 'OTHER'}`) : undefined}>
              {(id) => <Input id={id} dir="ltr" className="font-mono" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder={p.placeholder} autoComplete="off" />}
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              {fields.map((f) => (
                <Field key={f.key} label={t(`integ.cred.${provider}.${f.key}`)} hint={t(`integ.credHint.${provider}.${f.key}`)} className={fields.length % 2 === 1 && f === fields[fields.length - 1] ? 'sm:col-span-2' : undefined}>
                  {(id) => <Input id={id} dir="ltr" type="password" autoComplete="off" className="font-mono" value={creds[f.key]} onChange={(e) => setCreds({ ...creds, [f.key]: e.target.value })} placeholder={f.placeholder} />}
                </Field>
              ))}
            </div>
            {touched && domainOk && missing.length > 0 && <Note tone="warn">{t('integ.wizard.missingKeys')}</Note>}
            <p className="text-xs text-ink-500">{t('integ.wizard.keysSafe')}</p>
          </div>
        )}

        {step === 1 && (
          <div className="space-y-4">
            <p className="text-sm text-ink-600 dark:text-ink-300">{t('integ.wizard.defaultsIntro')}</p>
            {missing.length > 0 && <Note tone="warn">{t('integ.wizard.missingKeys')}</Note>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t('integ.field.service')}>{(id) => <Select id={id} value={defaults.defaultServiceLevel} onChange={(e) => setDefaults({ ...defaults, defaultServiceLevel: e.target.value })} options={SERVICE_LEVELS.map((s) => ({ value: s, label: t(`brand.service.${s}`) }))} />}</Field>
              <Field label={t('integ.field.weight')} hint={t('integ.field.weightHint')}>{(id) => <Input id={id} type="number" min={0.1} step={0.1} dir="ltr" value={defaults.weight} onChange={(e) => setDefaults({ ...defaults, weight: e.target.value })} trailing={<span className="text-xs">{t('integ.kg')}</span>} />}</Field>
              <Field label={t('integ.field.pickup')}>{(id) => <Select id={id} value={defaults.pickupLocationId} onChange={(e) => setDefaults({ ...defaults, pickupLocationId: e.target.value })} placeholder={t('integ.field.pickupDefault')} options={(locations.data ?? []).filter((l) => l.isActive).map((l) => ({ value: l.id, label: l.name }))} />}</Field>
              {p.hasCodGateways && <Field label={t('integ.field.codGateways')} hint={t('integ.field.codGatewaysHint')}>{(id) => <Input id={id} dir="ltr" value={defaults.codGateways} onChange={(e) => setDefaults({ ...defaults, codGateways: e.target.value })} />}</Field>}
            </div>
            <Switch checked={defaults.autoCreate} onChange={(v) => setDefaults({ ...defaults, autoCreate: v })} label={t('integ.field.autoCreate')} />
          </div>
        )}

        {step === 2 && created && (
          <div className="space-y-4">
            <Note tone="ok">{t('integ.wizard.created', { p: p.label })}</Note>
            <div>
              <p className="mb-2 text-sm font-semibold text-ink-800 dark:text-ink-100">{t('integ.wizard.webhooksTitle')}</p>
              <WebhookSetup conn={created} canManage defaultManualOpen={!created.capabilities.autoWebhooks} />
            </div>
            {created.capabilities.apiCredentials && (
              <div className="space-y-2 border-t border-ink-100 pt-4 dark:border-ink-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-ink-800 dark:text-ink-100">{t('integ.wizard.testTitle')}</p>
                  <Button size="sm" variant="outline" icon={<CheckCircle2 className="h-3.5 w-3.5" />} loading={test.isPending} onClick={() => test.mutate()}>{t('integ.action.test')}</Button>
                </div>
                {testRes && <Note tone={testRes.ok ? 'ok' : 'bad'}>{testRes.message}</Note>}
              </div>
            )}
            <p className="text-xs text-ink-500">{t('integ.wizard.afterHint')}</p>
          </div>
        )}
      </div>
    </Modal>
  );
}
