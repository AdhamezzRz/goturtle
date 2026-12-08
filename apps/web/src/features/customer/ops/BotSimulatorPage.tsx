import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bot, Headphones, MessagesSquare, RotateCcw, SendHorizontal, UserRound } from 'lucide-react';
import { api, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cn } from '@/lib/cn';
import { ago, phone as formatPhone, timeOnly } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, PageHeader, Skeleton } from '@/components/ui';
import { RequirePermission } from '@/portals/ops/components/opsb';
import { Ltr } from '../shared';
import type { BotMessage, BotSession, BotTurn } from '../types';
import '../i18n';

const QUICK = ['hi', 'فين شحنتي', '1', '2', '3', '4', '5', 'STOP', 'START'];

/** Ops → WhatsApp assistant: talk to the bot as a customer phone and read recent conversations. */
export default function BotSimulatorPage() {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [phone, setPhone] = useState('');
  const [text, setText] = useState('');
  const [messages, setMessages] = useState<BotMessage[]>([]);
  const [last, setLast] = useState<BotTurn | null>(null);
  const [viewing, setViewing] = useState<BotSession | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const sessions = useQuery({ queryKey: ['bot', 'sessions'], queryFn: () => api<Paginated<BotSession>>('/bot/sessions', { query: { pageSize: 20 } }) });
  const history = useQuery({
    queryKey: ['bot', 'messages', viewing?.id],
    queryFn: () => api<BotMessage[]>(`/bot/sessions/${viewing!.id}/messages`),
    enabled: !!viewing,
  });
  // Pre-fill the phone from the latest simulator conversation.
  useEffect(() => {
    if (phone || !sessions.data) return;
    const sim = sessions.data.data.find((s) => s.channel === 'SIMULATOR');
    if (sim) setPhone(sim.phone);
  }, [sessions.data, phone]);
  useEffect(() => { if (viewing && history.data) setMessages(history.data); }, [viewing, history.data]);
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [messages]);

  const send = useMutation({
    mutationFn: (body: string) => api<BotTurn>('/bot/simulate', { method: 'POST', body: { phone: phone.trim(), text: body } }),
    onSuccess: (turn) => {
      setMessages(turn.messages);
      setLast(turn);
      setViewing(null);
      setText('');
      void qc.invalidateQueries({ queryKey: ['bot', 'sessions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const reset = useMutation({
    mutationFn: () => api('/bot/simulate/reset', { method: 'POST', body: { phone: phone.trim() } }),
    onSuccess: () => { setMessages([]); setLast(null); toast.success(t('cx.bot.resetDone')); void qc.invalidateQueries({ queryKey: ['bot', 'sessions'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const canTalk = can('orders.update');
  const ready = phone.trim().length >= 8 && canTalk && !viewing;
  const submit = (body: string) => { if (ready && body.trim()) send.mutate(body.trim()); };

  return (
    <RequirePermission permission="orders.read">
      <PageHeader title={t('cx.bot.title')} subtitle={t('cx.bot.subtitle')} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card padded={false} className="flex h-[calc(100dvh-220px)] min-h-[520px] flex-col overflow-hidden">
          <div className="flex flex-wrap items-end gap-3 border-b border-ink-100 p-4 dark:border-ink-800">
            <Field label={t('cx.bot.phone')} className="min-w-0 flex-1">
              {(id) => <Input id={id} type="tel" dir="ltr" inputMode="tel" value={phone} disabled={!canTalk} onChange={(e) => { setPhone(e.target.value); setMessages([]); setLast(null); setViewing(null); }} placeholder="01012345678" />}
            </Field>
            <Button variant="outline" icon={<RotateCcw className="h-4 w-4" />} disabled={!canTalk || phone.trim().length < 8} loading={reset.isPending} onClick={() => reset.mutate()}>{t('cx.bot.reset')}</Button>
          </div>
          {viewing && (
            <div className="flex flex-wrap items-center justify-between gap-2 bg-ink-50 px-4 py-2 text-xs text-ink-600 dark:bg-ink-800/60 dark:text-ink-300">
              <span className="inline-flex items-center gap-2"><Badge>{t(`cx.bot.channel.${viewing.channel}`)}</Badge><Ltr className="font-mono">{formatPhone(viewing.phone)}</Ltr></span>
              <Button size="xs" variant="ghost" onClick={() => { setViewing(null); setMessages([]); }}>{t('action.close')}</Button>
            </div>
          )}
          <div ref={scroller} className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[#f3f1ea] p-4 dark:bg-ink-950" aria-live="polite">
            {viewing && history.isLoading ? (
              <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-2/3" />)}</div>
            ) : messages.length === 0 ? (
              <EmptyState icon={<MessagesSquare className="h-7 w-7" />} title={t('cx.bot.start')} />
            ) : (
              messages.map((m) => <Bubble key={m.id} m={m} />)
            )}
          </div>
          {last && (
            <div className="flex flex-wrap items-center gap-2 border-t border-ink-100 px-4 py-2 text-xs text-ink-500 dark:border-ink-800">
              <span>{t('cx.bot.intent')}: <Ltr className="font-mono text-ink-700 dark:text-ink-200">{last.intent}</Ltr></span>
              <span>·</span>
              <span>{t('cx.bot.state')}: <Ltr className="font-mono text-ink-700 dark:text-ink-200">{last.state}</Ltr></span>
              {last.rateLimited && <Badge tone="warning">{t('cx.bot.rateLimited')}</Badge>}
            </div>
          )}
          <div className="border-t border-ink-100 p-3 dark:border-ink-800">
            <p className="sr-only">{t('cx.bot.quick')}</p>
            <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1">
              {QUICK.map((qr) => (
                <button key={qr} type="button" disabled={!ready || send.isPending} onClick={() => submit(qr)} className="shrink-0 rounded-full bg-white px-3 py-1 text-sm font-medium text-turtle-700 ring-1 ring-turtle-200 hover:bg-turtle-50 disabled:opacity-50 dark:bg-ink-900 dark:text-turtle-300 dark:ring-turtle-800 dark:hover:bg-ink-800">
                  {qr}
                </button>
              ))}
            </div>
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); submit(text); }}>
              <Input className="flex-1" value={text} maxLength={1000} disabled={!ready} onChange={(e) => setText(e.target.value)} placeholder={t('cx.bot.type')} aria-label={t('cx.bot.type')} />
              <Button type="submit" icon={<SendHorizontal className="h-4 w-4 rtl:-scale-x-100" />} disabled={!ready || !text.trim()} loading={send.isPending}>{t('cx.bot.send')}</Button>
            </form>
          </div>
        </Card>

        <Card>
          <CardHeader title={t('cx.bot.sessions')} />
          {sessions.isLoading ? (
            <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>
          ) : !sessions.data?.data.length ? (
            <EmptyState icon={<Bot className="h-7 w-7" />} title={t('cx.bot.noSessions')} />
          ) : (
            <ul className="-mx-2 space-y-1">
              {sessions.data.data.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    onClick={() => { setViewing(s); setLast(null); if (s.channel === 'SIMULATOR') setPhone(s.phone); }}
                    className={cn('w-full rounded-xl px-2 py-2 text-start hover:bg-ink-50 dark:hover:bg-ink-800', viewing?.id === s.id && 'bg-turtle-50 dark:bg-turtle-950')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Ltr className="font-mono text-sm font-semibold text-ink-900 dark:text-ink-50">{formatPhone(s.phone)}</Ltr>
                      <span className="text-xs text-ink-500">{s.lastInboundAt ? ago(s.lastInboundAt) : ''}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge>{t(`cx.bot.channel.${s.channel}`)}</Badge>
                      <Badge tone="neutral"><Ltr className="font-mono">{s.state}</Ltr></Badge>
                      {s.ticketId && <Badge tone="info"><Headphones className="h-3 w-3" />{t('cx.bot.ticket')}</Badge>}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </RequirePermission>
  );
}

function Bubble({ m }: { m: BotMessage }) {
  const { t } = useI18n();
  const inbound = m.direction === 'IN';
  return (
    <div className={cn('flex', inbound ? 'justify-end' : 'justify-start')}>
      <div className={cn(
        'max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm sm:max-w-[70%]',
        inbound ? 'rounded-ee-sm bg-lime-100 text-ink-900 dark:bg-turtle-800 dark:text-white' : 'rounded-es-sm bg-white text-ink-900 dark:bg-ink-800 dark:text-ink-50',
      )}>
        <p className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold text-ink-500 dark:text-ink-300">
          {inbound ? <UserRound className="h-3 w-3" /> : <Bot className="h-3 w-3" />}
          {inbound ? t('cx.bot.you') : t('cx.bot.assistant')}
        </p>
        <p dir="auto" className="whitespace-pre-wrap break-words">{m.body}</p>
        <p className="mt-1 text-end text-[10px] text-ink-500 dark:text-ink-300"><Ltr>{timeOnly(m.createdAt)}</Ltr></p>
      </div>
    </div>
  );
}
