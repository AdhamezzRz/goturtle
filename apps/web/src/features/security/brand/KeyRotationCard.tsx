import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { ago, dateTime, num } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, Field, Modal, Select } from '@/components/ui';
import type { RotationDueKey } from '../api';
import { CopyButton } from '../ui';
import '../i18n';

type Rotated = { name: string; key: string; previous: { expiresAt: string; overlapHours: number } };

/** Brand portal → Developers → API keys: keys due for rotation, with a no-downtime rotate. Renders nothing when none are due. */
export function KeyRotationCard() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['api-keys', 'rotation-due'], queryFn: () => api<{ rotationDays: number; keys: RotationDueKey[] }>('/api-keys/rotation-due') });
  const [pick, setPick] = useState<RotationDueKey | null>(null);
  const [overlap, setOverlap] = useState('');
  const [done, setDone] = useState<Rotated | null>(null);
  const rotate = useMutation({
    mutationFn: (k: RotationDueKey) => api<Rotated>(`/api-keys/${k.id}/rotate`, { method: 'POST', body: overlap ? { overlapHours: Number(overlap) } : {} }),
    onSuccess: (r) => { setPick(null); setDone(r); void qc.invalidateQueries({ queryKey: ['api-keys'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const keys = q.data?.keys ?? [];
  if (!keys.length && !done) return null;
  return (
    <>
      {keys.length > 0 && (
        <Card className="border-amber-200 dark:border-amber-900">
          <p className="flex items-center gap-2 font-semibold text-ink-900 dark:text-white"><AlertTriangle className="h-4 w-4 text-amber-600" />{keys.length === 1 ? t('sec.rotate.titleOne') : t('sec.rotate.title', { n: num(keys.length) })}</p>
          <p className="mt-1 text-sm text-ink-500">{t('sec.rotate.hint', { n: num(q.data?.rotationDays ?? 90) })}</p>
          <ul className="mt-3 divide-y divide-ink-100 dark:divide-ink-800">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{k.name} <span dir="ltr" className="font-mono text-xs text-ink-500">{k.prefix}…</span></p>
                  <p className="text-xs text-ink-500">{t('sec.keys.days', { n: num(k.ageDays) })} · {t('sec.keys.lastUsed')}: {k.lastUsedAt ? ago(k.lastUsedAt) : t('sec.keys.never')}</p>
                </div>
                <Button size="sm" variant="outline" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => setPick(k)}>{t('sec.rotate.rotate')}</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Modal
        open={!!pick}
        onClose={() => setPick(null)}
        title={t('sec.rotate.confirmTitle', { name: pick?.name ?? '' })}
        footer={<><Button variant="outline" onClick={() => setPick(null)}>{t('action.cancel')}</Button><Button loading={rotate.isPending} onClick={() => pick && rotate.mutate(pick)}>{t('sec.rotate.rotate')}</Button></>}
      >
        <div className="space-y-4 text-sm">
          <p className="text-ink-600 dark:text-ink-300">{t('sec.rotate.body')}</p>
          <Field label={t('sec.rotate.overlap')}>
            {(id) => <Select id={id} value={overlap} onChange={(e) => setOverlap(e.target.value)} options={[{ value: '', label: t('sec.rotate.overlapDefault') }, ...[0, 1, 24, 72, 168].map((h) => ({ value: String(h), label: h === 0 ? t('sec.rotate.now') : t('sec.rotate.hours', { n: num(h) }) }))]} />}
          </Field>
        </div>
      </Modal>
      <Modal open={!!done} onClose={() => setDone(null)} title={t('sec.rotate.doneTitle')} footer={<Button onClick={() => setDone(null)}>{t('sec.recovery.saved')}</Button>}>
        {done && (
          <div className="space-y-3 text-sm">
            <p dir="ltr" className="break-all rounded-lg bg-ink-50 px-3 py-2 text-start font-mono text-xs dark:bg-ink-800">{done.key}</p>
            <CopyButton text={done.key} />
            <p className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{t('sec.rotate.once')}</p>
            <p className="text-ink-600 dark:text-ink-300">{t('sec.rotate.oldUntil', { date: dateTime(done.previous.expiresAt) })} <Badge>{t('sec.rotate.hours', { n: num(done.previous.overlapHours) })}</Badge></p>
          </div>
        )}
      </Modal>
    </>
  );
}
