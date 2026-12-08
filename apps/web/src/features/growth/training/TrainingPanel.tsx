import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Check, CheckCircle2, ChevronDown, GraduationCap, Lock, PlayCircle, RotateCcw, Trophy, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Badge, Button, ErrorState, ProgressBar, Skeleton } from '@/components/ui';
import { cn } from '@/lib/cn';
import { num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import type { QuizAttempt, QuizResult, TrainingOverview } from '../api';
import '../i18n';

export type Fetcher = <T>(path: string, opts?: { method?: 'GET' | 'POST'; body?: unknown }) => Promise<T>;

/**
 * Hero training: read every module, then take the quiz. Used by hero applicants
 * (/join/status, applicant session) and by heroes in the app (/hero/training).
 */
export function TrainingPanel({ base, fetcher, queryKey }: { base: string; fetcher: Fetcher; queryKey: readonly unknown[] }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [open, setOpen] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<QuizAttempt | null>(null);
  const [result, setResult] = useState<QuizResult | null>(null);
  const overview = useQuery({ queryKey, queryFn: () => fetcher<TrainingOverview>(base) });
  const complete = useMutation({
    mutationFn: (moduleId: string) => fetcher<TrainingOverview>(`${base}/modules/${moduleId}/complete`, { method: 'POST', body: {} }),
    onSuccess: (o, moduleId) => {
      qc.setQueryData(queryKey, o);
      const idx = o.modules.findIndex((m) => m.id === moduleId);
      setOpen(o.modules.slice(idx + 1).find((m) => !m.completed)?.id ?? null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const start = useMutation({
    mutationFn: () => fetcher<QuizAttempt>(`${base}/attempts`, { method: 'POST', body: {} }),
    onSuccess: (a) => { setResult(null); setAttempt(a); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => overview.refetch()} />;
  if (!overview.data) return <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-16" /><Skeleton className="h-16" /></div>;
  const o = overview.data;
  const read = o.modules.filter((m) => m.completed).length;

  if (attempt) {
    return (
      <Quiz
        attempt={attempt} fetcher={fetcher} base={base}
        onDone={(r) => { setAttempt(null); setResult(r); void qc.invalidateQueries({ queryKey }); }}
        onCancel={() => setAttempt(null)}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-turtle-600 p-4 text-white">
        <div className="flex items-center gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-white/15"><GraduationCap className="h-6 w-6" /></span>
          <div className="min-w-0 flex-1">
            <p className="font-display text-lg font-semibold">{o.quiz.passed ? t('growth.train.passedTitle') : t('growth.train.title')}</p>
            <p className="text-sm text-white/80">{t('growth.train.progress', { read, total: o.modules.length, pct: o.passMarkPct })}</p>
          </div>
          {o.quiz.passed && <Badge className="!bg-lime-300 !text-turtle-950 !ring-0"><Trophy className="h-3 w-3" /> <span className="ltr">{o.quiz.bestScorePct}%</span></Badge>}
        </div>
        <ProgressBar value={o.modules.length ? (read / o.modules.length) * 100 : 100} className="mt-3 bg-white/20" />
      </div>

      {result && <ResultCard result={result} onRetry={() => start.mutate()} retrying={start.isPending} />}

      {o.modules.length === 0 && <p className="rounded-2xl border border-dashed border-ink-200 p-4 text-sm text-ink-500 dark:border-ink-700">{t('growth.train.noModules')}</p>}
      <ol className="space-y-2">
        {o.modules.map((m, i) => (
          <ModuleItem
            key={m.id} index={i} module={m} open={open === m.id} onToggle={() => setOpen(open === m.id ? null : m.id)}
            onComplete={() => complete.mutate(m.id)} completing={complete.isPending && complete.variables === m.id}
          />
        ))}
      </ol>

      <div className={cn('rounded-2xl border p-4', o.quiz.unlocked ? 'border-turtle-200 bg-white dark:border-turtle-900 dark:bg-ink-900' : 'border-ink-100 bg-ink-50 dark:border-ink-800 dark:bg-ink-900/60')}>
        <div className="flex items-start gap-3">
          <span className={cn('grid h-10 w-10 shrink-0 place-items-center rounded-xl', o.quiz.unlocked ? 'bg-lime-300 text-turtle-900' : 'bg-ink-200 text-ink-500 dark:bg-ink-800')}>{o.quiz.unlocked ? <PlayCircle className="h-5 w-5" /> : <Lock className="h-5 w-5" />}</span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t('growth.train.quiz')}</p>
            <p className="text-sm text-ink-500">
              {!o.quiz.available ? t('growth.train.quizNotReady') : !o.quiz.unlocked ? t('growth.train.quizLocked') : t('growth.train.quizInfo', { n: o.questionsPerAttempt, pct: o.passMarkPct })}
            </p>
            {o.quiz.attemptsCount > 0 && <p className="mt-1 text-xs text-ink-500">{t('growth.train.attempts', { n: num(o.quiz.attemptsCount), best: o.quiz.bestScorePct })}</p>}
          </div>
        </div>
        {o.quiz.unlocked && (
          <Button block className="mt-3" size="lg" loading={start.isPending} onClick={() => start.mutate()} icon={o.quiz.attemptsCount ? <RotateCcw className="h-4 w-4" /> : <PlayCircle className="h-4 w-4" />}>
            {o.quiz.passed ? t('growth.train.retake') : o.quiz.attemptsCount ? t('growth.train.tryAgain') : t('growth.train.start')}
          </Button>
        )}
      </div>
    </div>
  );
}

function ModuleItem({ index, module: m, open, onToggle, onComplete, completing }: { index: number; module: TrainingOverview['modules'][number]; open: boolean; onToggle: () => void; onComplete: () => void; completing: boolean }) {
  const { t, pick } = useI18n();
  return (
    <li className="overflow-hidden rounded-2xl border border-ink-100 bg-white dark:border-ink-800 dark:bg-ink-900">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 p-3.5 text-start">
        <span className={cn('grid h-9 w-9 shrink-0 place-items-center rounded-xl text-sm font-bold', m.completed ? 'bg-turtle-600 text-white' : 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300')}>
          {m.completed ? <Check className="h-4 w-4" /> : <span className="ltr">{index + 1}</span>}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold text-ink-900 dark:text-white">{pick(m, 'title')}</span>
          <span className="block text-xs text-ink-500">{m.completed ? t('growth.train.read') : t('growth.train.toRead')}</span>
        </span>
        <ChevronDown className={cn('h-5 w-5 shrink-0 text-ink-400 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="border-t border-ink-100 p-4 dark:border-ink-800">
          <div className="whitespace-pre-line text-sm leading-relaxed text-ink-700 dark:text-ink-200">{pick(m, 'body')}</div>
          {m.videoUrl && (
            <a href={m.videoUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-2 rounded-lg bg-ink-100 px-3 py-2 text-sm font-semibold text-ink-800 hover:bg-ink-200 dark:bg-ink-800 dark:text-ink-100">
              <PlayCircle className="h-4 w-4 text-red-600" /> {t('growth.train.watch')}
            </a>
          )}
          {!m.completed && <Button block className="mt-4" loading={completing} icon={<BookOpen className="h-4 w-4" />} onClick={onComplete}>{t('growth.train.markRead')}</Button>}
        </div>
      )}
    </li>
  );
}

function Quiz({ attempt, fetcher, base, onDone, onCancel }: { attempt: QuizAttempt; fetcher: Fetcher; base: string; onDone: (r: QuizResult) => void; onCancel: () => void }) {
  const { t, pick } = useI18n();
  const [answers, setAnswers] = useState<number[]>(() => attempt.questions.map(() => -1));
  const submit = useMutation({
    mutationFn: () => fetcher<QuizResult>(`${base}/attempts/${attempt.attemptId}/submit`, { method: 'POST', body: { answers } }),
    onSuccess: onDone,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const answered = answers.filter((a) => a >= 0).length;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="font-display text-lg font-semibold">{t('growth.train.quiz')}</p>
        <Badge tone="info">{t('growth.train.answered', { n: answered, total: answers.length })}</Badge>
      </div>
      <ol className="space-y-3">
        {attempt.questions.map((q, qi) => (
          <li key={q.id} className="rounded-2xl border border-ink-100 bg-white p-4 dark:border-ink-800 dark:bg-ink-900">
            <p className="font-semibold text-ink-900 dark:text-white"><span className="ltr me-1 text-ink-400">{qi + 1}.</span>{pick({ ar: q.textAr, en: q.textEn })}</p>
            <div className="mt-3 space-y-2" role="radiogroup">
              {q.options.map((opt, oi) => {
                const chosen = answers[qi] === oi;
                return (
                  <button
                    key={oi} type="button" role="radio" aria-checked={chosen}
                    onClick={() => setAnswers((s) => s.map((v, i) => (i === qi ? oi : v)))}
                    className={cn('flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-start text-sm transition', chosen ? 'border-turtle-600 bg-turtle-50 font-semibold text-turtle-900 ring-1 ring-turtle-600 dark:bg-turtle-950 dark:text-turtle-100' : 'border-ink-200 hover:border-ink-300 dark:border-ink-700')}
                  >
                    <span className={cn('h-4 w-4 shrink-0 rounded-full border-2', chosen ? 'border-turtle-600 bg-turtle-600 shadow-[inset_0_0_0_2px_white]' : 'border-ink-300')} />
                    {pick(opt)}
                  </button>
                );
              })}
            </div>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button variant="outline" onClick={onCancel}>{t('action.back')}</Button>
        <Button className="flex-1" size="lg" disabled={answered < answers.length} loading={submit.isPending} onClick={() => submit.mutate()}>{t('growth.train.submit')}</Button>
      </div>
    </div>
  );
}

function ResultCard({ result, onRetry, retrying }: { result: QuizResult; onRetry: () => void; retrying: boolean }) {
  const { t } = useI18n();
  return (
    <div className={cn('rounded-2xl p-4', result.passed ? 'bg-lime-300 text-turtle-950' : 'bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-100')}>
      <div className="flex items-center gap-3">
        {result.passed ? <CheckCircle2 className="h-8 w-8 shrink-0" /> : <XCircle className="h-8 w-8 shrink-0" />}
        <div className="min-w-0 flex-1">
          <p className="font-display text-lg font-semibold">{result.passed ? t('growth.train.resultPass') : t('growth.train.resultFail')}</p>
          <p className="text-sm">{t('growth.train.score', { score: result.scorePct, right: result.correctCount, total: result.totalCount, pct: result.passMarkPct })}</p>
        </div>
      </div>
      {!result.passed && <Button className="mt-3" variant="secondary" loading={retrying} onClick={onRetry} icon={<RotateCcw className="h-4 w-4" />}>{t('growth.train.tryAgain')}</Button>}
    </div>
  );
}
