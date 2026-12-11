import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, ArrowUpRight, FlaskConical, KeyRound, Link2, ShieldCheck, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, Modal } from '@/components/ui';
import { LangTabs, SecretBox } from '@/portals/brand/components/devtools';
import { TestResult } from './ResultView';
import type { CustomBatchResult, CustomConnection, CustomResult } from './types';

const GENERIC_BODY = {
  order_id: '1042',
  name: 'Mona El Sayed',
  phone: '01012345678',
  address: '12 Makram Ebeid St, Nasr City',
  city: 'Cairo',
  product: 'Glass set',
  quantity: 2,
  total: 450,
  payment: 'cod',
};

/** One order of the sample (small enough to read), or a generic body. */
function exampleBody(sample: unknown): string {
  const one = Array.isArray(sample) ? sample[0] : sample;
  if (one && typeof one === 'object') {
    const text = JSON.stringify(one, null, 2);
    if (text.length <= 1400) return text;
  }
  return JSON.stringify(GENERIC_BODY, null, 2);
}

const shell = (s: string) => s.replace(/'/g, `'\\''`);

function snippets(url: string, secret: string, body: string) {
  const compact = JSON.stringify(JSON.parse(body));
  return [
    {
      key: 'curl',
      label: 'cURL',
      code: `curl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -H 'Authorization: Bearer ${secret}' \\\n  -d '${shell(body)}'`,
    },
    {
      key: 'signed',
      label: 'cURL + HMAC',
      code: `BODY='${shell(compact)}'\nSIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac '${secret}' | sed 's/^.* //')\n\ncurl -X POST '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -H "X-GoTurtle-Signature: sha256=$SIG" \\\n  -d "$BODY"`,
    },
    {
      key: 'php',
      label: 'PHP',
      code: `<?php\n$order = json_decode('${shell(compact)}', true); // your order\n\n$ch = curl_init('${url}');\ncurl_setopt_array($ch, [\n  CURLOPT_POST => true,\n  CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer ${secret}'],\n  CURLOPT_POSTFIELDS => json_encode($order),\n  CURLOPT_RETURNTRANSFER => true,\n]);\n$answer = json_decode(curl_exec($ch), true); // ['ok' => true, 'action' => 'created', 'trackingNumber' => '…']\ncurl_close($ch);`,
    },
    {
      key: 'node',
      label: 'Node.js',
      code: `const order = ${body.split('\n').join('\n')};\n\nconst res = await fetch('${url}', {\n  method: 'POST',\n  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ${secret}' },\n  body: JSON.stringify(order),\n});\nconst answer = await res.json(); // { ok: true, action: 'created', trackingNumber: '…' }`,
    },
  ];
}

const TOOLS = ['zapier', 'make', 'n8n'] as const;

/** Ways to authenticate, with the exact header / query a sender sets. */
const AUTH = [
  { key: 'header', code: 'Authorization: Bearer <secret>' },
  { key: 'hmac', code: 'X-GoTurtle-Signature: sha256=<signature>' },
  { key: 'url', code: '…/orders?token=<secret>' },
] as const;
const ANSWERS = [200, 401, 404, 413, 429] as const;
const ACTIONS = ['created', 'duplicate', 'cancelled', 'ignored', 'rejected'];

/**
 * What to enter in each tool, step by step. App, module, node and field names are
 * the ones in each vendor's own documentation (Zapier "Webhooks by Zapier",
 * Make "HTTP › Make a request", n8n "HTTP Request"); they stay in English because
 * that is how the tools show them.
 */
const RECIPES: Record<(typeof TOOLS)[number], string[][]> = {
  zapier: [
    ['Webhooks by Zapier'],
    ['POST'],
    ['URL = {url}', 'Payload Type = JSON', 'Data = name, phone, address, total …'],
    ['Authorization = Bearer {secret}'],
  ],
  make: [
    ['HTTP › Make a request'],
    ['URL = {url}', 'Method = POST'],
    ['Headers: Authorization = Bearer {secret}'],
    ['Body content type = application/JSON', 'Body input method = JSON string', 'Body content = { "name": "…", "phone": "…" }'],
  ],
  n8n: [
    ['HTTP Request'],
    ['Method = POST', 'URL = {url}'],
    ['Send Headers = on', 'Authorization = Bearer {secret}'],
    ['Send Body = on', 'Body Content Type = JSON', 'Specify Body = Using JSON'],
  ],
};
const TOOL_LABEL: Record<(typeof TOOLS)[number], string> = { zapier: 'Zapier', make: 'Make', n8n: 'n8n' };

/**
 * "Link & secret": the webhook URL, the secret, how to authenticate, copy-paste
 * examples, no-code recipes and the dry-run test.
 */
export function ConnectPanel({ conn, sample, dirty }: { conn: CustomConnection; sample: unknown; dirty: boolean }) {
  const { t } = useI18n();
  const [tool, setTool] = useState<(typeof TOOLS)[number]>('zapier');
  const [result, setResult] = useState<CustomResult | CustomBatchResult | null>(null);
  const secret = conn.inboundSecret ?? t('brand.custom.secretPlaceholder');
  const body = exampleBody(sample);
  const hasSample = sample !== null && sample !== undefined;
  const test = useMutation({
    mutationFn: () => api<CustomResult | CustomBatchResult>(`/integrations/custom/${conn.id}/test`, { method: 'POST', body: hasSample ? { sample } : {} }),
    onSuccess: setResult,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canTest = hasSample || conn.receivedCount > 0;

  return (
    <div className="grid gap-6 xl:grid-cols-2 [&>*]:min-w-0">
      <div className="space-y-6">
        <Card>
          <Title icon={<Link2 className="h-4 w-4" />} title={t('brand.custom.url')} subtitle={t('brand.custom.urlHint')} />
          <SecretBox value={conn.webhookUrl} />
          <div className="mt-4">
            {conn.inboundSecret ? (
              <>
                <SecretBox value={conn.inboundSecret} label={<span className="flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" />{t('brand.custom.secret')}</span>} />
                <p className="mt-2 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-200"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{t('brand.custom.secretPrivate')}</p>
              </>
            ) : (
              <p className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600 dark:bg-ink-800/60 dark:text-ink-300">{t('brand.custom.secretOwner')}</p>
            )}
          </div>
          {conn.inboundSecret && (
            <div className="mt-4">
              {conn.auth.allowUrlToken ? (
                <>
                  <SecretBox value={`${conn.webhookUrl}?token=${encodeURIComponent(conn.inboundSecret)}`} label={t('brand.custom.urlToken')} />
                  <p className="mt-1 text-xs text-ink-500">{t('brand.custom.urlTokenHint')}</p>
                </>
              ) : (
                <p className="text-xs text-ink-500">{t('brand.custom.urlTokenOff')}</p>
              )}
            </div>
          )}
        </Card>

        <Card>
          <Title icon={<ShieldCheck className="h-4 w-4" />} title={t('brand.custom.auth.title')} />
          <ol className="space-y-3">
            {AUTH.map((m, i) => {
              const off = m.key === 'url' && !conn.auth.allowUrlToken;
              return (
                <li key={m.key} className={cn('flex gap-3', off && 'opacity-50')}>
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink-100 text-xs font-bold text-ink-600 dark:bg-ink-800 dark:text-ink-300">{num(i + 1)}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink-900 dark:text-white">{t(`brand.custom.auth.${m.key}.t`)}</p>
                    <Code>{m.code}</Code>
                    <p className="mt-1 text-xs text-ink-500">{off ? t('brand.custom.auth.off') : t(`brand.custom.auth.${m.key}.n`)}</p>
                  </div>
                </li>
              );
            })}
          </ol>
          <div className="mt-4 border-t border-ink-100 pt-4 dark:border-ink-800">
            <p className="mb-2 text-sm font-semibold text-ink-900 dark:text-white">{t('brand.custom.answers.title')}</p>
            <ul className="space-y-2 text-xs text-ink-600 dark:text-ink-300">
              {ANSWERS.map((code) => (
                <li key={code} className="flex gap-2">
                  <span dir="ltr" className={cn('h-fit shrink-0 rounded-md px-1.5 py-0.5 font-mono font-semibold', code === 200 ? 'bg-turtle-100 text-turtle-800 dark:bg-turtle-950 dark:text-turtle-300' : 'bg-ink-100 text-ink-700 dark:bg-ink-800 dark:text-ink-200')}>{code}</span>
                  <span className="min-w-0">
                    {t(`brand.custom.answers.${code}`)}
                    {code === 200 && <span dir="ltr" className="mt-1 flex flex-wrap gap-1">{ACTIONS.map((a) => <code key={a} className="rounded bg-ink-100 px-1.5 py-0.5 font-mono text-[11px] text-ink-700 dark:bg-ink-800 dark:text-ink-200">{a}</code>)}</span>}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs font-medium text-turtle-700 dark:text-turtle-400">{t('brand.custom.answers.safe')}</p>
          </div>
        </Card>

        <Card>
          <Title icon={<FlaskConical className="h-4 w-4" />} title={t('brand.custom.test.title')} subtitle={t('brand.custom.test.hint')} />
          {dirty && <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">{t('brand.custom.test.unsaved')}</p>}
          <Button icon={<FlaskConical className="h-4 w-4" />} loading={test.isPending} disabled={!canTest} onClick={() => test.mutate()}>{t('brand.custom.test')}</Button>
          {!canTest && <p className="mt-2 text-xs text-ink-500">{t('brand.custom.test.needSample')}</p>}
        </Card>
      </div>

      <div className="space-y-6">
        <Card>
          <Title title={t('brand.custom.examples')} />
          <LangTabs tabs={snippets(conn.webhookUrl, secret, body)} />
        </Card>

        <Card>
          <Title title={t('brand.custom.recipes')} subtitle={t('brand.custom.recipes.body')} />
          <div className="mb-3 flex gap-1" role="tablist">
            {TOOLS.map((k) => (
              <button key={k} type="button" role="tab" aria-selected={tool === k} onClick={() => setTool(k)} className={cn('rounded-lg px-3 py-1 text-xs font-semibold transition', tool === k ? 'bg-ink-900 text-white dark:bg-white dark:text-ink-900' : 'text-ink-500 hover:bg-ink-100 dark:hover:bg-ink-800')}>
                {TOOL_LABEL[k]}
              </button>
            ))}
          </div>
          <ol className="space-y-3">
            {RECIPES[tool].map((lines, i) => (
              <li key={i} className="flex gap-3">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink-100 text-xs font-bold text-ink-600 dark:bg-ink-800 dark:text-ink-300">{num(i + 1)}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-ink-700 dark:text-ink-200">{t(`brand.custom.recipe.${tool}.${i + 1}`)}</p>
                  {lines.map((l) => <Code key={l}>{l.replace('{url}', conn.webhookUrl).replace('{secret}', secret)}</Code>)}
                </div>
              </li>
            ))}
            <li className="flex gap-3">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-turtle-600 text-xs font-bold text-white">{num(RECIPES[tool].length + 1)}</span>
              <p className="min-w-0 flex-1 text-sm text-ink-700 dark:text-ink-200">{t('brand.custom.recipe.last')}</p>
            </li>
          </ol>
          {tool === 'zapier' && <p className="mt-3 text-xs text-ink-500">{t('brand.custom.recipe.zapier.note')}</p>}
        </Card>

        <Card>
          <Title icon={<Webhook className="h-4 w-4" />} title={t('brand.custom.outbound.title')} subtitle={t('brand.custom.outbound.body')} />
          <Link to="/brand/developers?tab=webhooks"><Button variant="outline" size="sm" iconEnd={<ArrowUpRight className="h-3.5 w-3.5" />}>{t('brand.custom.outbound.link')}</Button></Link>
        </Card>
      </div>

      <Modal open={!!result} onClose={() => setResult(null)} size="lg" title={t('brand.custom.test.result')} footer={<Button onClick={() => setResult(null)}>{t('action.close')}</Button>}>
        {result && <TestResult result={result} />}
      </Modal>
    </div>
  );
}

/** One line of something to type or pick — always left-to-right, even inside Arabic text. */
function Code({ children }: { children: string }) {
  return <code dir="ltr" className="mt-1 block w-fit max-w-full break-all rounded-lg bg-ink-100 px-2 py-1 text-start font-mono text-xs text-ink-800 dark:bg-ink-800 dark:text-ink-100">{children}</code>;
}

function Title({ icon, title, subtitle }: { icon?: ReactNode; title: string; subtitle?: string }) {
  return (
    <div className="mb-4 flex items-start gap-3">
      {icon && <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300">{icon}</span>}
      <div className="min-w-0">
        <h3 className="font-semibold text-ink-900 dark:text-white">{title}</h3>
        {subtitle && <p className="mt-0.5 text-sm text-ink-500">{subtitle}</p>}
      </div>
    </div>
  );
}
