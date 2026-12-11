import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, BookOpen, ChevronLeft, Download, FileJson, Repeat, Rocket, ShieldCheck, TriangleAlert, Webhook, Wrench } from 'lucide-react';
import { api } from '@/lib/api';
import { num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Badge, Button, Card, ErrorState, Field, PageHeader, Select, Skeleton, type BadgeTone } from '@/components/ui';
import { SectionTitle } from '../../../components/common';
import { CodeBlock, LangTabs } from '../../../components/devtools';
import '../i18n';
// The examples are real files: each one was run against the API as it is shown here.
import flowSh from './examples/flow.sh?raw';
import flowMjs from './examples/flow.mjs?raw';
import flowPhp from './examples/flow.php?raw';
import flowPy from './examples/flow.py?raw';
import verifySh from './examples/verify.sh?raw';
import verifyMjs from './examples/verify.mjs?raw';
import verifyPhp from './examples/verify.php?raw';
import verifyPy from './examples/verify.py?raw';

type Bilingual = { en: string; ar: string };
type Action = 'fix' | 'retry' | 'auth' | 'ignore';

interface Reference {
  idempotency: { header: string; replayedHeader: string; retentionDays: number };
  webhooks: {
    signatureHeader: string;
    eventHeader: string;
    deliveryHeader: string;
    toleranceSeconds: number;
    timeoutSeconds: number;
    retryAfterSeconds: number[];
    events: Array<{ event: string; when: Bilingual; example: unknown }>;
  };
  errors: { envelope: unknown; codes: Array<{ code: string; status: number; action: Action; meaning: Bilingual }> };
}

const STEPS = ['create', 'label', 'status', 'cancel'] as const;
type StepKey = (typeof STEPS)[number];

const LANGUAGES = [
  { key: 'curl', label: 'cURL', flow: flowSh, verify: verifySh },
  { key: 'node', label: 'Node.js', flow: flowMjs, verify: verifyMjs },
  { key: 'php', label: 'PHP', flow: flowPhp, verify: verifyPhp },
  { key: 'python', label: 'Python', flow: flowPy, verify: verifyPy },
];

const PLACEHOLDER_ORIGIN = 'https://YOUR-GOTURTLE';

/** Splits an example file on its `[step]` marker comments; the part before the first marker is the setup. */
function sections(source: string): Record<'setup' | StepKey, string> {
  const out: Record<string, string[]> = { setup: [] };
  let current = 'setup';
  for (const line of source.replace(/\r\n/g, '\n').split('\n')) {
    const marker = /^\s*(?:#|\/\/)\s*\[(\w+)\]\s*$/.exec(line);
    if (marker) {
      current = marker[1];
      out[current] = [];
    } else {
      out[current].push(line);
    }
  }
  const text = (key: string) => (out[key] ?? []).join('\n').trim();
  return { setup: text('setup'), create: text('create'), label: text('label'), status: text('status'), cancel: text('cancel') };
}

const ACTION_TONE: Record<Action, BadgeTone> = { fix: 'warning', retry: 'info', auth: 'danger', ignore: 'neutral' };

function duration(seconds: number, locale: 'ar' | 'en'): string {
  const [value, unit] = seconds >= 3600 ? [seconds / 3600, locale === 'ar' ? 'س' : 'h'] : seconds >= 60 ? [seconds / 60, locale === 'ar' ? 'د' : 'min'] : [seconds, locale === 'ar' ? 'ث' : 's'];
  return `${num(value)} ${unit}`;
}

export default function ApiGuidePage() {
  const { t, locale } = useI18n();
  const origin = window.location.origin;
  const base = `${origin}/api/v1`;
  const ref = useQuery({ queryKey: ['developers', 'reference'], queryFn: () => api<Reference>('/developers/reference'), staleTime: 5 * 60_000 });
  const examples = useMemo(
    () => LANGUAGES.map((l) => ({ ...l, full: l.flow.split(PLACEHOLDER_ORIGIN).join(origin).trim(), parts: sections(l.flow.split(PLACEHOLDER_ORIGIN).join(origin)) })),
    [origin],
  );
  const stepTabs = (step: StepKey) =>
    examples.map((l) => ({
      key: l.key,
      label: l.label,
      // The first step carries the setup (address, key, helper) the later steps rely on.
      code: step === 'create' ? `${l.parts.setup}\n\n${l.parts.create}` : l.parts[step],
    }));

  return (
    <div>
      <PageHeader
        title={t('brand.int.api.title')}
        subtitle={t('brand.int.api.subtitle')}
        breadcrumb={
          <Link to="/brand/developers?tab=docs" className="inline-flex items-center gap-1 text-sm text-ink-500 hover:text-turtle-700 dark:hover:text-turtle-300">
            <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
            {t('brand.int.back')}
          </Link>
        }
        actions={
          <a href="/api/v1/developers/postman-collection" download>
            <Button variant="outline" icon={<Download className="h-4 w-4" />}>{t('brand.int.api.postman')}</Button>
          </a>
        }
      />
      <div className="space-y-6 [&>*]:min-w-0">
        <Card>
          <SectionTitle icon={<Rocket />} title={t('brand.int.api.before')} />
          <ul className="space-y-2 text-sm text-ink-700 dark:text-ink-200">
            <li>
              • {t('brand.int.api.before1')}{' '}
              <Link to="/brand/developers?tab=keys" className="font-medium text-turtle-700 underline dark:text-turtle-300">{t('brand.dev.tab.keys')}</Link>
            </li>
            <li>
              • {t('brand.int.api.before2')}{' '}
              <code className="ltr break-all rounded bg-ink-100 px-1.5 py-0.5 font-mono text-xs text-ink-800 dark:bg-ink-800 dark:text-ink-100">{base}</code>
            </li>
            <li>• {t('brand.int.api.before3')}</li>
          </ul>
          <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            {t('brand.int.api.sandbox')}
          </p>
        </Card>

        {STEPS.map((step) => (
          <Card key={step}>
            <SectionTitle title={t(`brand.int.api.step.${step}`)} subtitle={t(`brand.int.api.step.${step}Hint`)} />
            <LangTabs tabs={stepTabs(step)} />
          </Card>
        ))}

        <Card>
          <details>
            <summary className="cursor-pointer select-none font-semibold text-ink-900 dark:text-white">{t('brand.int.api.full')}</summary>
            <div className="mt-4">
              <LangTabs tabs={examples.map((l) => ({ key: l.key, label: l.label, code: l.full }))} />
            </div>
          </details>
        </Card>

        <Card>
          <SectionTitle icon={<Webhook />} title={t('brand.int.api.hooks')} subtitle={t('brand.int.api.hooksHint')} />
          {ref.isLoading ? <Skeleton className="h-40 w-full" /> : ref.error || !ref.data ? <ErrorState error={ref.error} onRetry={() => ref.refetch()} /> : <Events data={ref.data} />}
        </Card>

        <Card>
          <SectionTitle
            icon={<ShieldCheck />}
            title={t('brand.int.api.verify')}
            subtitle={t('brand.int.api.verifyHint', { n: num(Math.round((ref.data?.webhooks.toleranceSeconds ?? 300) / 60)) })}
          />
          <LangTabs tabs={LANGUAGES.map((l) => ({ key: l.key, label: l.key === 'curl' ? 'Shell (openssl)' : l.label, code: l.verify.trim() }))} />
          {ref.data && (
            <>
              <p className="mb-1.5 mt-5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('brand.int.api.headers')}</p>
              <CodeBlock
                lang="headers"
                code={`${ref.data.webhooks.signatureHeader}: t=1796800000,v1=5f2b…\n${ref.data.webhooks.eventHeader}: order.delivered\n${ref.data.webhooks.deliveryHeader}: <delivery id>`}
              />
              <p className="mt-3 text-sm text-ink-600 dark:text-ink-300">
                {t('brand.int.api.retries', {
                  t: num(ref.data.webhooks.timeoutSeconds),
                  list: ref.data.webhooks.retryAfterSeconds.map((s) => duration(s, locale)).join(locale === 'ar' ? '، ' : ', '),
                })}
              </p>
            </>
          )}
        </Card>

        <Card>
          <SectionTitle icon={<Repeat />} title={t('brand.int.api.idem')} />
          <ul className="space-y-2 text-sm text-ink-700 dark:text-ink-200">
            <li>• {t('brand.int.api.idem1')}</li>
            <li>• {t('brand.int.api.idem2')}</li>
            <li>• {t('brand.int.api.idem3', { n: num(ref.data?.idempotency.retentionDays ?? 30) })}</li>
          </ul>
        </Card>

        <Card>
          <SectionTitle icon={<TriangleAlert />} title={t('brand.int.api.errors')} subtitle={t('brand.int.api.errorsHint')} />
          {ref.isLoading ? (
            <Skeleton className="h-40 w-full" />
          ) : ref.error || !ref.data ? (
            <ErrorState error={ref.error} onRetry={() => ref.refetch()} />
          ) : (
            <>
              <CodeBlock lang="json" code={JSON.stringify(ref.data.errors.envelope, null, 2)} />
              <ul className="mt-4 divide-y divide-ink-100 dark:divide-ink-800">
                {ref.data.errors.codes.map((c) => (
                  <li key={c.code} className="grid grid-cols-1 gap-1.5 py-3 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)_auto] sm:items-start sm:gap-4">
                    <p className="flex flex-wrap items-center gap-2">
                      {c.code.startsWith('(none)') ? (
                        <span className="text-xs font-semibold text-ink-500">{t('brand.int.api.noCode')}</span>
                      ) : (
                        <code className="ltr break-all font-mono text-xs font-semibold text-ink-900 dark:text-white">{c.code}</code>
                      )}
                      <Badge className="ltr font-mono">HTTP {c.status}</Badge>
                    </p>
                    <p className="text-sm text-ink-700 dark:text-ink-200"><Rich text={c.meaning[locale]} /></p>
                    <p><Badge tone={ACTION_TONE[c.action]}>{t(`brand.int.api.action.${c.action}`)}</Badge></p>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Card>

        <Card>
          <SectionTitle icon={<Wrench />} title={t('brand.int.api.tools')} />
          <div className="flex flex-wrap gap-3">
            <a href="/api/v1/developers/postman-collection" download>
              <Button icon={<Download className="h-4 w-4" />}>{t('brand.int.api.postman')}</Button>
            </a>
            <a href="/api/docs" target="_blank" rel="noreferrer">
              <Button variant="outline" icon={<BookOpen className="h-4 w-4" />}>{t('brand.int.api.reference')}</Button>
            </a>
            <a href="/api/docs/openapi.json" target="_blank" rel="noreferrer">
              <Button variant="outline" icon={<FileJson className="h-4 w-4" />}>{t('brand.int.api.openapi')}</Button>
            </a>
          </div>
          <p className="mt-2 text-xs text-ink-500">{t('brand.int.api.postmanHint')}</p>
          <p className="mb-2 mt-5 text-sm font-medium text-ink-700 dark:text-ink-200">{t('brand.int.api.more')}</p>
          <ul className="space-y-2 text-sm">
            {(
              [
                ['GET /orders?status=…&from=…&q=…', 'list'],
                ['GET /orders/by-tracking/{trackingNumber}', 'byTracking'],
                ['POST /pricing/quote', 'quote'],
                ['GET /network/zones/serviceable', 'zones'],
                ['POST /orders/labels/link', 'labels'],
              ] as const
            ).map(([path, key]) => (
              <li key={key} className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
                <code className="ltr shrink-0 break-all font-mono text-xs font-semibold text-ink-900 dark:text-white">{path}</code>
                <span className="text-ink-600 dark:text-ink-300">{t(`brand.int.api.more.${key}`)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-ink-600 dark:text-ink-300">{t('brand.int.api.more.hooks')}</p>
        </Card>
      </div>
    </div>
  );
}

/** Text with `field names` in backticks: those parts are shown as code, left-to-right. */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) =>
        i % 2 === 1 ? (
          <code key={i} className="ltr rounded bg-ink-100 px-1 py-0.5 font-mono text-[0.8em] text-ink-800 dark:bg-ink-800 dark:text-ink-100">{part}</code>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  );
}

function Events({ data }: { data: Reference }) {
  const { t, locale } = useI18n();
  const [selected, setSelected] = useState(data.webhooks.events[0]?.event ?? '');
  const event = data.webhooks.events.find((e) => e.event === selected) ?? data.webhooks.events[0];
  if (!event) return null;
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
      <div className="space-y-3">
        <Field label={t('brand.int.api.event')} hint={t('brand.int.api.eventsHint')}>
          {(id) => <Select id={id} dir="ltr" className="font-mono" value={event.event} onChange={(e) => setSelected(e.target.value)} options={data.webhooks.events.map((e) => ({ value: e.event, label: e.event }))} />}
        </Field>
        <div>
          <p className="text-xs font-medium text-ink-500">{t('brand.int.api.when')}</p>
          <p className="text-sm text-ink-800 dark:text-ink-100">{event.when[locale]}</p>
        </div>
      </div>
      <CodeBlock lang="json" code={JSON.stringify(event.example, null, 2)} />
    </div>
  );
}
