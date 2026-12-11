import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import { Badge, Input } from '@/components/ui';
import type { FieldRule, PathInfo } from './types';

const CUSTOM = '__type__';
const short = (s: string, n = 34) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const selectClass =
  'h-10 w-full min-w-0 rounded-xl border border-ink-200 bg-white px-3 text-sm text-ink-900 outline-none transition focus:border-turtle-500 focus:ring-2 focus:ring-turtle-500/20 dark:border-ink-700 dark:bg-ink-900 dark:text-ink-50';

/** Leaves a merchant can read a value from (lists and objects are not values). */
export const valuePaths = (paths: PathInfo[]) => paths.filter((p) => p.type !== 'list' && p.type !== 'object');

/**
 * One field of the sample: a dropdown of every path found in it, each with its
 * sample value beside it. Falls back to typing when there is no sample or the
 * field is not in it.
 */
export function PathSelect({
  id, value, onChange, paths, label, invalid, emptyLabel, pickOnly,
}: { id?: string; value: string; onChange: (v: string) => void; paths: PathInfo[]; label?: string; invalid?: boolean; emptyLabel?: string; pickOnly?: boolean }) {
  const { t } = useI18n();
  const known = useMemo(() => new Set(paths.map((p) => p.path)), [paths]);
  const [typing, setTyping] = useState(false);
  const manual = typing || (!paths.length && !pickOnly);
  if (manual) {
    return (
      <div className="flex min-w-0 items-center gap-1">
        <Input id={id} dir="ltr" aria-label={label} invalid={invalid} className="font-mono text-[13px]" value={value} onChange={(e) => onChange(e.target.value)} placeholder={t('brand.custom.pathPh')} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        {!!paths.length && (
          <button type="button" className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-turtle-700 hover:bg-turtle-50 dark:text-turtle-400 dark:hover:bg-turtle-950" onClick={() => setTyping(false)}>
            {t('brand.custom.pickList')}
          </button>
        )}
      </div>
    );
  }
  return (
    <select
      id={id}
      dir="ltr"
      aria-label={label}
      className={cn(selectClass, invalid && 'border-red-400', !value && 'text-ink-400')}
      value={value}
      onChange={(e) => {
        if (e.target.value === CUSTOM) setTyping(true);
        else onChange(e.target.value);
      }}
    >
      <option value="">{emptyLabel ?? t('brand.custom.notMapped')}</option>
      {value && !known.has(value) && <option value={value}>{`${value}  (${t('brand.custom.notInSample')})`}</option>}
      {paths.map((p) => (
        <option key={p.path} value={p.path}>{p.preview ? `${p.path}  =  ${short(p.preview)}` : p.path}</option>
      ))}
      <option value={CUSTOM}>{t('brand.custom.typePath')}</option>
    </select>
  );
}

/** "In the sample: 01012345678" under a dropdown. */
export function SampleValue({ path, paths }: { path: string; paths: PathInfo[] }) {
  const { t } = useI18n();
  if (!path || !paths.length) return null;
  const hit = paths.find((p) => p.path === path);
  if (!hit) return <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">{t('brand.custom.notInSample')}</p>;
  return (
    <p className="mt-1 flex min-w-0 items-baseline gap-1.5 text-xs text-ink-500">
      <span className="shrink-0">{t('brand.custom.inSample')}</span>
      {hit.preview ? <bdi className="min-w-0 truncate font-medium text-ink-800 dark:text-ink-100">{hit.preview}</bdi> : <span className="italic">{t('brand.custom.emptyInSample')}</span>}
    </p>
  );
}

const SEPARATORS = [
  { value: ' ', key: 'space' },
  { value: ', ', key: 'comma' },
  { value: ' - ', key: 'dash' },
  { value: '', key: 'none' },
] as const;

/**
 * One GoTurtle field: where it comes from in the sample. The simple case is a
 * single dropdown; "more options" adds joined fields ("first name" + "last
 * name"), fallbacks ("if empty, use…") and a fixed value.
 */
export function FieldRow({
  label, hint, required, rule, onChange, paths, error, allowDefault = true,
}: {
  label: string; hint?: string; required?: boolean; rule: FieldRule | undefined; onChange: (r: FieldRule | undefined) => void; paths: PathInfo[]; error?: ReactNode; allowDefault?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const alts = rule?.from.length ? rule.from : [['']];
  const rich = alts.length > 1 || alts.some((a) => a.length > 1) || !!rule?.default;
  const [open, setOpen] = useState(rich);
  useEffect(() => {
    if (rich) setOpen(true);
  }, [rich]);
  const joined = alts.some((a) => a.length > 1);
  const commit = (from: string[][], patch: Partial<FieldRule> = {}) => onChange({ ...(rule ?? { from: [] }), ...patch, from });
  const setPath = (a: number, j: number, v: string) => commit(alts.map((alt, ai) => (ai === a ? alt.map((p, pj) => (pj === j ? v : p)) : alt)));
  const removePath = (a: number, j: number) => {
    const next = alts.map((alt, ai) => (ai === a ? alt.filter((_, pj) => pj !== j) : alt)).filter((alt) => alt.length);
    commit(next.length ? next : [['']]);
  };
  const addJoin = (a: number) => commit(alts.map((alt, ai) => (ai === a ? [...alt, ''] : alt)), rule?.sep === undefined ? { sep: ' ' } : {});
  const addAlt = () => commit([...alts, ['']]);

  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <label htmlFor={`${id}-0-0`} className="text-sm font-medium text-ink-800 dark:text-ink-100">{label}</label>
        {required && <Badge tone="warning">{t('brand.custom.required')}</Badge>}
      </div>
      <div className="space-y-2">
        {alts.map((alt, a) => (
          <div key={a} className="min-w-0">
            {a > 0 && <p className="mb-1 text-xs font-medium text-ink-500">{t('brand.custom.orElse')}</p>}
            <div className="space-y-1.5">
              {alt.map((path, j) => (
                <div key={j} className="min-w-0">
                  {j > 0 && <p className="mb-1 text-xs text-ink-400">+ {t('brand.custom.plus')}</p>}
                  <div className="flex min-w-0 items-center gap-1">
                    <div className="min-w-0 flex-1">
                      <PathSelect id={`${id}-${a}-${j}`} label={label} value={path} onChange={(v) => setPath(a, j, v)} paths={paths} invalid={!!error && a === 0 && j === 0} />
                    </div>
                    {(a > 0 || j > 0) && (
                      <button type="button" aria-label={t('brand.custom.remove')} title={t('brand.custom.remove')} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-ink-400 hover:bg-ink-100 hover:text-red-600 dark:hover:bg-ink-800" onClick={() => removePath(a, j)}>
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <SampleValue path={path} paths={paths} />
                </div>
              ))}
            </div>
            {open && (
              <button type="button" className="mt-1.5 inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium text-turtle-700 hover:bg-turtle-50 dark:text-turtle-400 dark:hover:bg-turtle-950" onClick={() => addJoin(a)}>
                <Plus className="h-3 w-3" />{t('brand.custom.addJoin')}
              </button>
            )}
          </div>
        ))}
      </div>
      {open && (
        <div className="mt-2 space-y-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800/50">
          <button type="button" className="inline-flex items-center gap-1 text-xs font-medium text-turtle-700 dark:text-turtle-400" onClick={addAlt}>
            <Plus className="h-3 w-3" />{t('brand.custom.addAlt')}
          </button>
          {joined && (
            <label className="flex flex-wrap items-center gap-2 text-xs text-ink-600 dark:text-ink-300">
              <span>{t('brand.custom.sep')}</span>
              <select className="h-8 rounded-lg border border-ink-200 bg-white px-2 text-xs dark:border-ink-700 dark:bg-ink-900" value={rule?.sep ?? ' '} onChange={(e) => commit(alts, { sep: e.target.value })}>
                {SEPARATORS.map((s) => <option key={s.key} value={s.value}>{t(`brand.custom.sep.${s.key}`)}</option>)}
              </select>
            </label>
          )}
          {allowDefault && (
            <label className="block text-xs text-ink-600 dark:text-ink-300">
              <span className="mb-1 block">{t('brand.custom.default')}</span>
              <Input className="h-9 text-sm" value={rule?.default ?? ''} onChange={(e) => commit(alts, { default: e.target.value })} />
            </label>
          )}
        </div>
      )}
      <div className="mt-1 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          {error ? <p className="text-xs font-medium text-red-600 dark:text-red-400">{error}</p> : hint ? <p className="text-xs text-ink-500">{hint}</p> : null}
        </div>
        <button type="button" aria-expanded={open} className="inline-flex shrink-0 items-center gap-1 rounded-lg py-0.5 text-xs text-ink-500 hover:text-ink-800 dark:hover:text-ink-200" onClick={() => setOpen(!open)}>
          {open ? t('brand.custom.less') : t('brand.custom.more')}
          <ChevronDown className={cn('h-3 w-3 transition', open && 'rotate-180')} />
        </button>
      </div>
    </div>
  );
}

/** Comma-separated list of values ("cod, cash, كاش") edited as plain text. */
export function ValuesInput({ id, values, onChange, placeholder }: { id?: string; values: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const joinedValues = values.join(', ');
  const [text, setText] = useState(joinedValues);
  // Keep what the user is typing (trailing comma, spaces) unless the list changed from outside.
  useEffect(() => {
    setText((cur) => (split(cur).join('|') === values.join('|') ? cur : joinedValues));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joinedValues]);
  return (
    <Input
      id={id}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(split(e.target.value));
      }}
    />
  );
}
const split = (s: string) => s.split(/[,،\n]/).map((x) => x.trim()).filter(Boolean);

/** Collapsible group of fields. */
export function Group({ title, children, defaultOpen = true, badge }: { title: string; children: ReactNode; defaultOpen?: boolean; badge?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="border-t border-ink-100 pt-4 first:border-t-0 first:pt-0 dark:border-ink-800">
      <button type="button" aria-expanded={open} className="flex w-full items-center justify-between gap-3 text-start" onClick={() => setOpen(!open)}>
        <span className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-semibold text-ink-900 dark:text-white">{title}{badge}</span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-ink-400 transition', open && 'rotate-180')} />
      </button>
      {open && <div className="mt-4 grid gap-x-5 gap-y-5 sm:grid-cols-2 [&>*]:min-w-0">{children}</div>}
    </section>
  );
}
