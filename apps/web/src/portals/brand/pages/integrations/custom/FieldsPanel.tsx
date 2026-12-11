import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, CheckCircle2, Inbox, Loader2, Save, Sparkles, Wand2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useDebounced } from '@/lib/hooks';
import { ago } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, ConfirmDialog, Field, Select, Textarea } from '@/components/ui';
import { Segmented } from '@/portals/brand/components/common';
import { CodeBlock } from '@/portals/brand/components/devtools';
import { FieldRow, Group, PathSelect, SampleValue, ValuesInput, valuePaths } from './FieldEditor';
import { ResultView } from './ResultView';
import {
  DEFAULT_CANCEL_VALUES, cleanMapping, parseSample,
  type CustomConnection, type CustomMapping, type CustomPreset, type FieldKey, type FieldRule, type MappingIssue, type PathInfo, type PreviewResponse, type SampleResponse, type SuggestResponse, type ValueRule,
} from './types';

/** Short stable key for a sample (query cache key — the sample itself can be large). */
function hashOf(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${h}`;
}

const issuesOf = (err: unknown): MappingIssue[] => {
  if (err instanceof ApiError && err.code === 'INVALID_MAPPING') {
    const list = (err.details as { issues?: MappingIssue[] } | undefined)?.issues;
    if (Array.isArray(list)) return list;
  }
  return [];
};

/**
 * The "Fields" tab: 1) get a sample order, 2) say which field is which,
 * 3) watch the order GoTurtle would create update live, then save.
 */
export function FieldsPanel({
  conn, mapping, onMapping, sample, onSample, dirty, canEdit, presets, initialExample, onSaved, onNext,
}: {
  conn: CustomConnection;
  mapping: CustomMapping;
  onMapping: (m: CustomMapping) => void;
  sample: unknown;
  onSample: (s: unknown) => void;
  dirty: boolean;
  canEdit: boolean;
  presets: CustomPreset[];
  initialExample: string | null;
  onSaved: (m: CustomMapping) => void;
  onNext: () => void;
}) {
  const { t, locale, dir } = useI18n();
  const hasSample = sample !== null && sample !== undefined;
  const [picking, setPicking] = useState(false);
  const [text, setText] = useState('');
  const [textError, setTextError] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [paths, setPaths] = useState<PathInfo[]>([]);
  const [itemPaths, setItemPaths] = useState<PathInfo[]>([]);
  const [pending, setPending] = useState<SuggestResponse | null>(null);
  const [missing, setMissing] = useState<FieldKey[]>([]);
  const [saveIssues, setSaveIssues] = useState<MappingIssue[]>([]);
  const fieldCount = Object.keys(cleanMapping(mapping).fields).length;

  // ---------------------------------------------------------------- sample
  const lastQ = useQuery({ queryKey: ['custom-sample', conn.id], queryFn: () => api<SampleResponse>(`/integrations/custom/${conn.id}/sample`) });
  const applied = useRef(false);

  const applySuggestion = (s: SuggestResponse) => {
    onMapping(s.mapping);
    setPaths(s.paths);
    setItemPaths(s.itemPaths);
    setMissing(s.missing);
    setPending(null);
    toast.success(t('brand.custom.suggest.done', { n: Object.keys(s.mapping.fields).length }));
  };
  const suggest = useMutation({
    mutationFn: (payload: { sample: unknown; auto: boolean }) => api<SuggestResponse>(`/integrations/custom/${conn.id}/suggest`, { method: 'POST', body: { sample: payload.sample } }),
    onSuccess: (s, payload) => {
      // Never overwrite work silently: ask when fields are already matched.
      if (!payload.auto && fieldCount > 0) setPending(s);
      else applySuggestion(s);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const load = (value: unknown) => {
    onSample(value);
    setPicking(false);
    setTextError(false);
    setMissing([]);
    // First sample on an empty connection: suggest right away — one click less.
    if (canEdit && fieldCount === 0) suggest.mutate({ sample: value, auto: true });
  };

  useEffect(() => {
    if (applied.current || hasSample) return;
    if (initialExample) {
      const preset = presets.find((p) => p.id === initialExample);
      if (preset) {
        applied.current = true;
        load(preset.sample);
        return;
      }
      if (!presets.length) return; // presets still loading
    }
    if (lastQ.data?.sample !== null && lastQ.data?.sample !== undefined) {
      applied.current = true;
      load(lastQ.data.sample);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastQ.data, presets, initialExample, hasSample]);

  const useLast = async () => {
    const r = await lastQ.refetch();
    if (r.data?.sample !== null && r.data?.sample !== undefined) load(r.data.sample);
    else toast.message(t('brand.custom.sample.none'));
  };
  const readText = () => {
    const parsed = parseSample(text);
    if (!parsed.ok) return setTextError(true);
    load(parsed.value);
  };

  // ---------------------------------------------------------------- live preview
  const clean = useMemo(() => cleanMapping(mapping), [mapping]);
  // The mapping is debounced while typing; a new sample is previewed at once.
  const mappingJson = useMemo(() => JSON.stringify(clean), [clean]);
  const settledMapping = useDebounced(mappingJson, 500);
  const sampleKey = useMemo(() => hashOf(JSON.stringify(sample ?? null)), [sample]);
  const previewQ = useQuery({
    queryKey: ['custom-preview', conn.id, sampleKey, settledMapping],
    queryFn: () => api<PreviewResponse>(`/integrations/custom/${conn.id}/preview`, { method: 'POST', body: { sample, mapping: JSON.parse(settledMapping) } }),
    enabled: hasSample && canEdit,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 30_000,
  });
  useEffect(() => {
    if (previewQ.data) {
      setPaths(previewQ.data.paths);
      setItemPaths(previewQ.data.itemPaths);
    }
  }, [previewQ.data]);
  const liveIssues = previewQ.isError ? issuesOf(previewQ.error) : [];
  const issues = liveIssues.length ? liveIssues : saveIssues;
  const waiting = hasSample && (previewQ.isFetching || settledMapping !== mappingJson);

  const save = useMutation({
    mutationFn: () => api<{ mapping: CustomMapping }>(`/integrations/custom/${conn.id}/mapping`, { method: 'PUT', body: { mapping: clean } }),
    onSuccess: (r) => { setSaveIssues([]); onSaved(r.mapping); toast.success(t('brand.custom.saved')); },
    onError: (e) => {
      const list = issuesOf(e);
      setSaveIssues(list);
      if (!list.length) toast.error(errorMessage(e));
    },
  });
  useEffect(() => setSaveIssues([]), [mapping]);

  // ---------------------------------------------------------------- helpers
  const values = useMemo(() => valuePaths(paths), [paths]);
  const lists = useMemo(() => paths.filter((p) => p.type === 'list'), [paths]);
  const itemValues = useMemo(() => valuePaths(itemPaths), [itemPaths]);
  const set = (patch: Partial<CustomMapping>) => onMapping({ ...mapping, ...patch });
  const setField = (key: FieldKey, rule: FieldRule | undefined) => {
    const fields = { ...mapping.fields };
    if (rule) fields[key] = rule;
    else delete fields[key];
    set({ fields });
  };
  const label = (key: FieldKey) => t(`brand.custom.field.${key}`);
  const issueLabel = (i: MappingIssue) => {
    const m = /^fields\.([A-Za-z]+)/.exec(i.field);
    const name = m ? label(m[1] as FieldKey)
      : i.field.startsWith('items') ? t('brand.custom.group.items')
      : i.field.startsWith('payment') ? t('brand.custom.pay.field')
      : i.field.startsWith('cancel') ? t('brand.custom.adv.cancel')
      : i.field.startsWith('onlyWhen') ? t('brand.custom.adv.only')
      : i.field.startsWith('root') ? t('brand.custom.adv.root')
      : i.field;
    return t(`brand.custom.issue.${i.code}`, { field: name });
  };
  const errorFor = (key: FieldKey) => {
    const hit = issues.find((i) => i.field === `fields.${key}` || i.field.startsWith(`fields.${key}.`));
    return hit ? issueLabel(hit) : undefined;
  };
  const row = (key: FieldKey, opts: { required?: boolean; hint?: boolean; allowDefault?: boolean } = {}) => (
    <FieldRow
      key={key}
      label={label(key)}
      hint={opts.hint ? t(`brand.custom.hint.${key}`) : undefined}
      required={opts.required}
      rule={mapping.fields[key]}
      onChange={(r) => setField(key, r)}
      paths={values}
      error={errorFor(key) ?? (missing.includes(key) && !mapping.fields[key]?.from.some((a) => a.some(Boolean)) ? t('brand.custom.issue.REQUIRED', { field: label(key) }) : undefined)}
      allowDefault={opts.allowDefault}
    />
  );
  const valueRule = (key: 'cancel' | 'onlyWhen', fieldLabel: string, valuesLabel: string, defaults: string[]) => {
    const rule: ValueRule = mapping[key] ?? { from: [], values: [] };
    const path = rule.from[0] ?? '';
    return (
      <>
        <div className="min-w-0">
          <Field label={fieldLabel}>
            {(id) => <PathSelect id={id} label={fieldLabel} value={path} paths={values} onChange={(v) => set({ [key]: v ? { from: [v], values: rule.values.length ? rule.values : defaults } : null } as Partial<CustomMapping>)} />}
          </Field>
          <SampleValue path={path} paths={values} />
        </div>
        <Field label={valuesLabel} hint={t('brand.custom.valuesHint')}>
          {(id) => <ValuesInput id={id} values={rule.values} onChange={(v) => set({ [key]: { from: rule.from, values: v } } as Partial<CustomMapping>)} />}
        </Field>
      </>
    );
  };
  const payPath = mapping.payment.from[0] ?? '';
  const amountRequired = !!payPath || mapping.payment.otherwise === 'COD';
  const result = previewQ.data?.result;
  const Next = dir === 'rtl' ? ArrowLeft : ArrowRight;

  const statusChip = !hasSample ? null : waiting ? (
    <span className="inline-flex items-center gap-1.5 text-xs text-ink-500"><Loader2 className="h-3.5 w-3.5 animate-spin" />{t('brand.custom.preview.checking')}</span>
  ) : null;

  const sampleOk = !!result && !issues.length && result.action !== 'rejected' && result.action !== 'unmapped';
  const chip = hasSample && (result || issues.length) ? (
    <a href="#custom-preview" className={cn('inline-flex items-center gap-1 lg:hidden', sampleOk ? 'text-turtle-700 dark:text-turtle-400' : 'text-red-600 dark:text-red-400')}>
      {sampleOk ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}{t(sampleOk ? 'brand.custom.chip.ok' : 'brand.custom.chip.bad')}
    </a>
  ) : null;
  const saveBar = (
    <div className="flex items-center justify-between gap-3">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-xs font-medium">
        {chip}
        <span className={cn(dirty ? 'text-amber-700 dark:text-amber-300' : 'text-ink-500')}>
          {dirty ? t('brand.custom.unsaved') : conn.mappingConfigured ? <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5 text-turtle-600" />{t('brand.custom.allSaved')}</span> : ''}
        </span>
      </span>
      {canEdit && <Button className="shrink-0" icon={<Save className="h-4 w-4" />} loading={save.isPending} disabled={!dirty && conn.mappingConfigured} onClick={() => save.mutate()}>{t('brand.custom.save')}</Button>}
    </div>
  );

  return (
    <div className="grid gap-6 pb-24 lg:grid-cols-[minmax(0,1fr)_380px] lg:pb-0 [&>*]:min-w-0">
      <div className="space-y-6">
        {/* ------------------------------------------------ step 1 */}
        <Card>
          <h2 className="font-semibold text-ink-900 dark:text-white">{t('brand.custom.step1')}</h2>
          {hasSample && !picking ? (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className="flex items-center gap-2 text-sm font-medium text-turtle-700 dark:text-turtle-400"><CheckCircle2 className="h-4 w-4" />{t('brand.custom.sample.loaded', { n: values.length })}</p>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setShowRaw(!showRaw)}>{showRaw ? t('brand.custom.sample.hide') : t('brand.custom.sample.show')}</Button>
                  <Button size="sm" variant="ghost" onClick={() => { setPicking(true); setText(''); }}>{t('brand.custom.sample.change')}</Button>
                </div>
              </div>
              {previewQ.data?.batch && <p className="rounded-xl bg-ink-50 px-3 py-2 text-xs text-ink-600 dark:bg-ink-800/60 dark:text-ink-300">{t('brand.custom.sample.batch', { n: previewQ.data.count })}</p>}
              {showRaw && <CodeBlock code={JSON.stringify(sample, null, 2)} lang="json" />}
              {canEdit && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="secondary" icon={<Wand2 className="h-4 w-4" />} loading={suggest.isPending} onClick={() => suggest.mutate({ sample, auto: false })}>{t('brand.custom.suggest')}</Button>
                  {!!missing.length && <p className="min-w-0 flex-1 text-xs text-amber-700 dark:text-amber-300">{t('brand.custom.suggest.missing', { fields: missing.map(label).join(locale === 'ar' ? '، ' : ', ') })}</p>}
                </div>
              )}
            </div>
          ) : (
            <div className="mt-2 space-y-4">
              <p className="text-sm text-ink-500">{t('brand.custom.sample.intro')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" icon={<Inbox className="h-4 w-4" />} loading={lastQ.isFetching} onClick={useLast}>{t('brand.custom.sample.useLast')}</Button>
                {lastQ.data?.receivedAt && <span className="text-xs text-ink-500">{t('brand.custom.sample.receivedAt', { when: ago(lastQ.data.receivedAt) })}</span>}
              </div>
              {!!presets.length && (
                <div className="max-w-sm">
                  <Select
                    aria-label={t('brand.custom.sample.example')}
                    value=""
                    placeholder={t('brand.custom.sample.example')}
                    onChange={(e) => {
                      const p = presets.find((x) => x.id === e.target.value);
                      if (p) load(p.sample);
                    }}
                    options={presets.map((p) => ({ value: p.id, label: p.label[locale] }))}
                  />
                </div>
              )}
              <Field label={t('brand.custom.sample.paste')} error={textError ? t('brand.custom.sample.invalid') : undefined}>
                {(id) => <Textarea id={id} dir="ltr" rows={7} className="font-mono text-[13px]" value={text} spellCheck={false} placeholder={t('brand.custom.sample.ph')} onChange={(e) => { setText(e.target.value); setTextError(false); }} />}
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button icon={<Sparkles className="h-4 w-4" />} disabled={!text.trim()} onClick={readText}>{t('brand.custom.sample.apply')}</Button>
                {hasSample && <Button variant="ghost" onClick={() => setPicking(false)}>{t('action.cancel')}</Button>}
              </div>
            </div>
          )}
        </Card>

        {/* ------------------------------------------------ step 2 */}
        <Card>
          <h2 className="font-semibold text-ink-900 dark:text-white">{t('brand.custom.step2')}</h2>
          {!hasSample && <p className="mt-1 text-sm text-ink-500">{t('brand.custom.sample.needed')}</p>}
          <fieldset disabled={!canEdit} className="mt-5 min-w-0 space-y-5">
            <Group title={t('brand.custom.group.customer')}>
              {row('name', { required: true, allowDefault: false })}
              {row('phone', { required: true, hint: true, allowDefault: false })}
              {row('altPhone', { allowDefault: false })}
            </Group>
            <Group title={t('brand.custom.group.address')}>
              {row('addressLine', { required: true, hint: true })}
              {row('city')}
            </Group>
            <Group title={t('brand.custom.group.payment')}>
              {row('amount', { required: amountRequired, hint: true, allowDefault: false })}
              <div className="min-w-0 space-y-1.5">
                <p className="text-sm font-medium text-ink-800 dark:text-ink-100">{t('brand.custom.unit.amount')}</p>
                <Segmented label={t('brand.custom.unit.amount')} className="flex w-full" value={mapping.amountUnit} onChange={(v) => set({ amountUnit: v })} options={[{ value: 'EGP', label: t('brand.custom.unit.EGP') }, { value: 'PIASTERS', label: t('brand.custom.unit.PIASTERS') }]} />
              </div>
              <div className="min-w-0">
                <Field label={t('brand.custom.pay.field')} hint={payPath ? undefined : t('brand.custom.pay.fieldHint')}>
                  {(id) => <PathSelect id={id} label={t('brand.custom.pay.field')} value={payPath} paths={values} onChange={(v) => set({ payment: { ...mapping.payment, from: v ? [v] : [] } })} />}
                </Field>
                <SampleValue path={payPath} paths={values} />
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="text-sm font-medium text-ink-800 dark:text-ink-100">{payPath ? t('brand.custom.pay.otherwise') : t('brand.custom.pay.always')}</p>
                <Segmented label={t('brand.custom.pay.otherwise')} className="flex w-full" value={mapping.payment.otherwise} onChange={(v) => set({ payment: { ...mapping.payment, otherwise: v } })} options={[{ value: 'COD', label: t('brand.custom.pay.COD') }, { value: 'PREPAID', label: t('brand.custom.pay.PREPAID') }]} />
              </div>
              {payPath && (
                <>
                  <Field label={t('brand.custom.pay.cod')} hint={t('brand.custom.valuesHint')}>
                    {(id) => <ValuesInput id={id} values={mapping.payment.codValues} onChange={(v) => set({ payment: { ...mapping.payment, codValues: v } })} />}
                  </Field>
                  <Field label={t('brand.custom.pay.prepaid')}>
                    {(id) => <ValuesInput id={id} values={mapping.payment.prepaidValues} onChange={(v) => set({ payment: { ...mapping.payment, prepaidValues: v } })} />}
                  </Field>
                </>
              )}
            </Group>
            <Group title={t('brand.custom.group.order')}>
              {row('externalId', { hint: true, allowDefault: false })}
              {row('reference', { allowDefault: false })}
            </Group>
            <Group title={t('brand.custom.group.items')}>
              <div className="min-w-0 sm:col-span-2">
                <Field label={t('brand.custom.items.path')} hint={t('brand.custom.items.hint')}>
                  {(id) => (
                    <PathSelect
                      id={id}
                      label={t('brand.custom.items.path')}
                      value={mapping.items?.path ?? ''}
                      paths={lists}
                      emptyLabel={t('brand.custom.items.none')}
                      pickOnly={hasSample}
                      onChange={(v) => set({ items: v ? { path: v, name: mapping.items?.name ?? [], quantity: mapping.items?.quantity ?? [], weight: mapping.items?.weight ?? [] } : null })}
                    />
                  )}
                </Field>
              </div>
              {mapping.items ? (
                (['name', 'quantity', 'weight'] as const).map((k) => (
                  <div key={k} className="min-w-0">
                    <Field label={t(`brand.custom.items.${k}`)}>
                      {(id) => <PathSelect id={id} label={t(`brand.custom.items.${k}`)} value={mapping.items?.[k][0] ?? ''} paths={itemValues} onChange={(v) => mapping.items && set({ items: { ...mapping.items, [k]: v ? [v] : [] } })} />}
                    </Field>
                    <SampleValue path={mapping.items?.[k][0] ?? ''} paths={itemValues} />
                  </div>
                ))
              ) : (
                <>
                  <p className="text-xs text-ink-500 sm:col-span-2">{t('brand.custom.items.single')}</p>
                  {row('description')}
                  {row('itemsCount')}
                </>
              )}
              {row('weight', { allowDefault: false })}
              <div className="min-w-0 space-y-1.5">
                <p className="text-sm font-medium text-ink-800 dark:text-ink-100">{t('brand.custom.unit.weight')}</p>
                <Segmented label={t('brand.custom.unit.weight')} className="flex w-full" value={mapping.weightUnit} onChange={(v) => set({ weightUnit: v })} options={[{ value: 'KG', label: t('brand.custom.unit.KG') }, { value: 'G', label: t('brand.custom.unit.G') }]} />
              </div>
            </Group>
            <Group title={t('brand.custom.group.more')} defaultOpen={false}>
              {row('building')}
              {row('floor')}
              {row('apartment')}
              {row('landmark')}
              {row('notes')}
              {row('currency', { hint: true })}
              {row('lat', { allowDefault: false })}
              {row('lng', { allowDefault: false })}
            </Group>
            <Group title={t('brand.custom.group.advanced')} defaultOpen={false}>
              <div className="min-w-0 sm:col-span-2">
                <Field label={t('brand.custom.adv.root')} hint={t('brand.custom.adv.rootHint', { n: conn.limits?.maxBatch ?? 50 })}>
                  {(id) => <input id={id} dir="ltr" className="h-10 w-full rounded-xl border border-ink-200 bg-white px-3 font-mono text-[13px] outline-none focus:border-turtle-500 dark:border-ink-700 dark:bg-ink-900" value={mapping.root} placeholder={t('brand.custom.adv.rootPh')} onChange={(e) => set({ root: e.target.value })} />}
                </Field>
              </div>
              <p className="text-xs text-ink-500 sm:col-span-2"><span className="font-semibold text-ink-800 dark:text-ink-100">{t('brand.custom.adv.cancel')}.</span> {t('brand.custom.adv.cancelHint')}</p>
              {valueRule('cancel', t('brand.custom.adv.cancelField'), t('brand.custom.adv.cancelValues'), DEFAULT_CANCEL_VALUES)}
              <p className="text-xs text-ink-500 sm:col-span-2"><span className="font-semibold text-ink-800 dark:text-ink-100">{t('brand.custom.adv.only')}.</span> {t('brand.custom.adv.onlyHint')}</p>
              {valueRule('onlyWhen', t('brand.custom.adv.onlyField'), t('brand.custom.adv.onlyValues'), [])}
            </Group>
          </fieldset>
        </Card>
      </div>

      {/* ------------------------------------------------ step 3 */}
      <div id="custom-preview" className="scroll-mt-20 space-y-4 lg:sticky lg:top-20 lg:self-start">
        <Card>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="font-semibold text-ink-900 dark:text-white">{t('brand.custom.step3')}</h2>
            {statusChip}
          </div>
          {!hasSample ? (
            <p className="rounded-xl bg-ink-50 px-3.5 py-4 text-sm text-ink-500 dark:bg-ink-800/60">{t('brand.custom.preview.empty')}</p>
          ) : result && !liveIssues.length ? (
            <div className={cn('transition-opacity', waiting && 'opacity-60')}><ResultView result={result} /></div>
          ) : previewQ.isError && !liveIssues.length ? (
            <p className="rounded-xl bg-red-50 px-3.5 py-3 text-sm text-red-800 dark:bg-red-950/60 dark:text-red-200">{errorMessage(previewQ.error)}</p>
          ) : !issues.length ? (
            <p className="flex items-center gap-2 text-sm text-ink-500"><Loader2 className="h-4 w-4 animate-spin" />{t('brand.custom.preview.checking')}</p>
          ) : null}
          {!!issues.length && (
            <div className="mt-3 rounded-xl bg-red-50 px-3.5 py-3 text-sm text-red-800 dark:bg-red-950/60 dark:text-red-200" role="alert">
              <p className="font-semibold">{t('brand.custom.fix')}</p>
              <ul className="mt-1 list-disc space-y-0.5 ps-5">{[...new Set(issues.map(issueLabel))].map((m) => <li key={m}>{m}</li>)}</ul>
            </div>
          )}
          <div className="mt-4 hidden border-t border-ink-100 pt-4 dark:border-ink-800 lg:block">{saveBar}</div>
        </Card>
        {conn.mappingConfigured && !dirty && (
          <Button variant="outline" block iconEnd={<Next className="h-4 w-4" />} onClick={onNext}>{t('brand.custom.nextConnect')}</Button>
        )}
      </div>

      {/* Phone: the save bar stays in reach while scrolling the fields — just above the portal's bottom navigation. */}
      <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 border-t border-ink-100 bg-white/95 px-4 py-3 backdrop-blur dark:border-ink-800 dark:bg-ink-950/95 lg:hidden">{saveBar}</div>

      <ConfirmDialog open={!!pending} onClose={() => setPending(null)} onConfirm={() => pending && applySuggestion(pending)} title={t('brand.custom.suggest.replaceTitle')} description={t('brand.custom.suggest.replaceBody')} confirmLabel={t('brand.custom.suggest')} />
    </div>
  );
}
