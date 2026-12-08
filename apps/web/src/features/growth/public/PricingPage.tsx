import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Banknote, Clock3, Minus, Package, Plus, Store } from 'lucide-react';
import { Button, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui';
import { cn } from '@/lib/cn';
import { money, num, parseEgp } from '@/lib/format';
import { useDebounced } from '@/lib/hooks';
import { errorMessage, useI18n } from '@/i18n';
import { estimateStore, publicApi, PUB, type CalculatorOptions, type QuoteResult, type ServiceLevel } from '../api';
import { Panel, PublicShell, PublicTitle } from '../ui';

/** Public price calculator (/pricing): a real quote from the plan chosen in Settings → Growth. */
export default function PricingPage() {
  const { t, pick, dir } = useI18n();
  const navigate = useNavigate();
  const Arrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const options = useQuery({ queryKey: ['growth', 'calculator', 'options'], queryFn: () => publicApi<CalculatorOptions>(`${PUB}/calculator/options`), staleTime: 300_000 });
  const saved = useMemo(() => estimateStore.get(), []);
  const [pickup, setPickup] = useState(saved?.pickupZoneId ?? '');
  const [delivery, setDelivery] = useState(saved?.deliveryZoneId ?? '');
  const [kg, setKg] = useState(saved ? String(saved.weightGrams / 1000) : '1');
  const [cod, setCod] = useState(saved ? String(saved.codAmountCents / 100) : '500');
  const [level, setLevel] = useState<ServiceLevel>(saved?.serviceLevel ?? 'STANDARD');

  const zones = useMemo(
    () => [...(options.data?.zones ?? [])].sort((a, b) => pick(a.city, 'name').localeCompare(pick(b.city, 'name')) || pick(a, 'name').localeCompare(pick(b, 'name'))),
    [options.data, pick],
  );
  useEffect(() => {
    if (!zones.length) return;
    if (!delivery || !zones.some((z) => z.id === delivery)) setDelivery(zones[0].id);
    if (pickup && !zones.some((z) => z.id === pickup)) setPickup('');
  }, [zones, delivery, pickup]);
  useEffect(() => {
    const levels = options.data?.serviceLevels ?? [];
    if (levels.length && !levels.includes(level)) setLevel(levels[0]);
  }, [options.data, level]);

  const weightGrams = Math.round(Number(kg.replace(',', '.')) * 1000);
  const codCents = cod.trim() === '' ? 0 : parseEgp(cod);
  const valid = !!delivery && Number.isFinite(weightGrams) && weightGrams >= 1 && weightGrams <= 100_000 && codCents !== null && codCents >= 0;
  // Debounce a string: a fresh object every render would restart the timer for ever.
  const debounced = useDebounced(JSON.stringify({ pickupZoneId: pickup || undefined, deliveryZoneId: delivery, weightGrams, codAmountCents: codCents ?? 0, serviceLevel: level }), 450);
  const input = useMemo(() => JSON.parse(debounced) as { pickupZoneId?: string; deliveryZoneId: string; weightGrams: number; codAmountCents: number; serviceLevel: ServiceLevel }, [debounced]);
  const quote = useQuery({
    queryKey: ['growth', 'calculator', 'quote', input],
    queryFn: () => publicApi<QuoteResult>(`${PUB}/calculator/quote`, { method: 'POST', body: input }),
    enabled: valid && !!input.deliveryZoneId && options.data?.enabled === true,
    placeholderData: (prev) => prev,
    staleTime: 60_000,
    retry: false,
  });

  const startShipping = () => {
    if (quote.data) {
      estimateStore.set({ pickupZoneId: pickup || null, deliveryZoneId: delivery, weightGrams: quote.data.input.weightGrams, codAmountCents: quote.data.input.codAmountCents, serviceLevel: quote.data.input.serviceLevel, totalFeesCents: quote.data.quote.totalFeesCents });
    }
    navigate('/signup', { state: { pickupZoneId: pickup || null } });
  };
  const stepKg = (d: number) => setKg((v) => String(Math.min(100, Math.max(0.5, Math.round(((Number(v) || 0) + d) * 2) / 2))));

  if (options.data && !options.data.enabled) {
    return (
      <PublicShell>
        <EmptyState className="py-24" title={t('growth.pricing.closed')} description={t('growth.pricing.closedBody')} action={<Button onClick={() => navigate('/signup')}>{t('growth.pricing.signupAnyway')}</Button>} />
      </PublicShell>
    );
  }

  const q = quote.data?.quote;
  const zoneOptions = zones.map((z) => ({ value: z.id, label: `${pick(z, 'name')} — ${pick(z.city, 'name')}` }));
  return (
    <PublicShell>
      <div className="pt-4 sm:pt-8">
        <PublicTitle kicker={t('growth.pricing.kicker')} title={t('growth.pricing.title')} body={t('growth.pricing.body')} />
      </div>
      <div className="mt-8 grid gap-5 lg:grid-cols-[1.1fr_.9fr]">
        <Panel>
          {options.isLoading ? (
            <div className="space-y-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
          ) : options.isError ? (
            <p className="text-sm text-red-600">{errorMessage(options.error)}</p>
          ) : (
            <form className="space-y-5" onSubmit={(e) => e.preventDefault()}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('growth.pricing.from')} hint={t('growth.pricing.fromHint')}>
                  {(id) => <Select id={id} value={pickup} onChange={(e) => setPickup(e.target.value)} options={zoneOptions} placeholder={t('growth.pricing.anyPickup')} />}
                </Field>
                <Field label={t('growth.pricing.to')}>
                  {(id) => <Select id={id} value={delivery} onChange={(e) => setDelivery(e.target.value)} options={zoneOptions} />}
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={t('growth.pricing.weight')} hint={options.data ? t('growth.pricing.included', { kg: num(options.data.includedWeightGrams / 1000) }) : undefined} error={valid || !kg ? undefined : t('growth.pricing.weightInvalid')}>
                  {(id) => (
                    <div className="flex items-center gap-2">
                      <Button variant="outline" aria-label="-" onClick={() => stepKg(-0.5)} icon={<Minus className="h-4 w-4" />} />
                      <Input id={id} inputMode="decimal" className="ltr flex-1 text-center" value={kg} onChange={(e) => setKg(e.target.value)} trailing={<span className="text-xs font-semibold">{t('growth.unit.kg')}</span>} />
                      <Button variant="outline" aria-label="+" onClick={() => stepKg(0.5)} icon={<Plus className="h-4 w-4" />} />
                    </div>
                  )}
                </Field>
                <Field label={t('growth.pricing.cod')} hint={t('growth.pricing.codHint')} error={codCents === null ? t('growth.pricing.codInvalid') : undefined}>
                  {(id) => <Input id={id} inputMode="decimal" className="ltr" value={cod} onChange={(e) => setCod(e.target.value)} trailing={<span className="text-xs font-semibold">{t('common.egp')}</span>} />}
                </Field>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.pricing.service')}</p>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(options.data?.serviceLevels ?? []).map((l) => (
                    <button
                      key={l} type="button" onClick={() => setLevel(l)} aria-pressed={level === l}
                      className={cn('rounded-xl border px-3 py-2.5 text-start text-sm transition', level === l ? 'border-turtle-600 bg-turtle-50 font-semibold text-turtle-800 ring-1 ring-turtle-600 dark:bg-turtle-950 dark:text-turtle-200' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}
                    >
                      {t(`growth.service.${l}`)}
                      <span className="block text-xs font-normal text-ink-500">{t(`growth.serviceHint.${l}`)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </form>
          )}
        </Panel>

        <aside className="relative overflow-hidden rounded-3xl bg-turtle-600 p-6 text-white shadow-[0_30px_60px_-20px_rgba(0,128,76,.55)] sm:p-7" aria-live="polite">
          <p className="text-sm font-medium text-white/80">{t('growth.pricing.youPay')}</p>
          {q ? (
            <>
              <p className={cn('mt-1 font-display text-5xl font-semibold tracking-tight text-lime-300 transition-opacity', quote.isFetching && 'opacity-60')}><span className="ltr">{money(q.totalFeesCents)}</span></p>
              <p className="mt-1 text-sm text-white/75">{t('growth.pricing.perParcel')}</p>
              <dl className="mt-6 space-y-2.5 text-sm">
                {q.breakdown.map((b) => (
                  <div key={b.key} className="flex items-center justify-between gap-3 border-b border-white/10 pb-2.5">
                    <dt className="text-white/80">{t(`growth.pricing.line.${b.key}`)}</dt>
                    <dd className="ltr font-semibold">{money(b.cents)}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-5 grid grid-cols-2 gap-2.5 text-sm">
                <div className="rounded-2xl bg-turtle-800/60 p-3">
                  <p className="flex items-center gap-1.5 text-white/70"><Banknote className="h-4 w-4" />{t('growth.pricing.youGet')}</p>
                  <p className="ltr mt-1 text-lg font-bold">{money(q.netToBrandCents)}</p>
                </div>
                <div className="rounded-2xl bg-turtle-800/60 p-3">
                  <p className="flex items-center gap-1.5 text-white/70"><Clock3 className="h-4 w-4" />{t('growth.pricing.sla')}</p>
                  <p className="mt-1 text-lg font-bold">{t('growth.pricing.hours', { n: num(quote.data!.deliveryZone.slaHours) })}</p>
                </div>
              </div>
              <Button size="lg" block className="mt-6 !bg-lime-300 !text-turtle-950 hover:!bg-lime-200" iconEnd={<Arrow className="h-4 w-4" />} onClick={startShipping} icon={<Store className="h-5 w-5" />}>
                {t('growth.pricing.start')}
              </Button>
              <p className="mt-3 text-xs text-white/70">{t('growth.pricing.note')}</p>
            </>
          ) : quote.isError ? (
            <p className="mt-4 text-sm text-white/90">{errorMessage(quote.error)}</p>
          ) : (
            <div className="mt-4 space-y-3">
              <Skeleton className="h-12 w-40 bg-white/20" />
              <Skeleton className="h-4 w-full bg-white/10" />
              <Skeleton className="h-4 w-5/6 bg-white/10" />
              <p className="flex items-center gap-2 pt-2 text-sm text-white/80"><Package className="h-4 w-4" />{t('growth.pricing.fill')}</p>
            </div>
          )}
        </aside>
      </div>
    </PublicShell>
  );
}
