import { useState } from 'react';
import { Check, ExternalLink, FileText, History, StickyNote, X } from 'lucide-react';
import { Badge, Button, Field, Input, Textarea, type BadgeTone } from '@/components/ui';
import { cn } from '@/lib/cn';
import { dateTime } from '@/lib/format';
import { useI18n } from '@/i18n';
import type { AppDocument, BrandAppStatus, DocType, DocumentState, HeroStage } from '../api';
import { DocStatusBadge } from '../ui';
import '../i18n';

const BRAND_TONE: Record<BrandAppStatus, BadgeTone> = { SUBMITTED: 'warning', CHANGES_REQUESTED: 'info', APPROVED: 'success', REJECTED: 'danger' };
export function BrandStatusBadge({ status }: { status: BrandAppStatus }) {
  const { t } = useI18n();
  return <Badge tone={BRAND_TONE[status]} dot>{t(`growth.brandStatus.${status}`)}</Badge>;
}

const STAGE_TONE: Record<HeroStage, BadgeTone> = { APPLIED: 'warning', DOCS_CHECKED: 'info', INTERVIEW: 'progress', TRAINING: 'progress', ACTIVATED: 'success', REJECTED: 'danger' };
export function StageBadge({ stage }: { stage: HeroStage }) {
  const { t } = useI18n();
  return <Badge tone={STAGE_TONE[stage]} dot>{t(`growth.heroStage.${stage}`)}</Badge>;
}

const isImage = (mime: string) => mime.startsWith('image/');

/**
 * Reviewer view of an application's papers: the current copy of each required
 * document with a large preview and accept / reject, plus older copies.
 */
export function DocumentReview({
  documents, state, canManage, busyId, onReview,
}: {
  documents: AppDocument[]; state: DocumentState; canManage: boolean; busyId?: string | null;
  onReview: (doc: AppDocument, status: 'ACCEPTED' | 'REJECTED', note?: string) => void;
}) {
  const { t } = useI18n();
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [showOld, setShowOld] = useState(false);
  const current = new Map<DocType, AppDocument>();
  for (const d of documents) if (!d.supersededAt) current.set(d.type, d);
  const older = documents.filter((d) => d.supersededAt);
  return (
    <div className="space-y-3">
      {state.required.map((type) => {
        const d = current.get(type);
        return (
          <div key={type} className="rounded-2xl border border-ink-100 p-3 dark:border-ink-800">
            <div className="flex items-start gap-3">
              <Preview doc={d ?? null} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-semibold text-ink-900 dark:text-white">{t(`growth.doc.${type}`)}</p>
                  {d ? <DocStatusBadge status={d.status} /> : <Badge tone="danger">{t('growth.doc.missing')}</Badge>}
                </div>
                {d && <p className="mt-0.5 text-xs text-ink-500">{t('growth.ops.uploadedAt', { date: dateTime(d.createdAt) })}</p>}
                {d?.reviewNote && <p className="mt-1 text-xs font-medium text-red-700 dark:text-red-300">{d.reviewNote}</p>}
                {d && canManage && d.status !== 'ACCEPTED' && rejecting !== d.id && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="xs" icon={<Check className="h-3.5 w-3.5" />} loading={busyId === d.id} onClick={() => onReview(d, 'ACCEPTED')}>{t('growth.ops.accept')}</Button>
                    {d.status !== 'REJECTED' && <Button size="xs" variant="outline" icon={<X className="h-3.5 w-3.5" />} onClick={() => { setRejecting(d.id); setNote(''); }}>{t('growth.ops.askNewCopy')}</Button>}
                  </div>
                )}
                {d && canManage && d.status === 'ACCEPTED' && (
                  <button type="button" className="mt-1 text-xs font-medium text-ink-500 hover:underline" onClick={() => { setRejecting(d.id); setNote(''); }}>{t('growth.ops.askNewCopy')}</button>
                )}
              </div>
            </div>
            {d && rejecting === d.id && (
              <div className="mt-3 space-y-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800/60">
                <Field label={t('growth.ops.rejectNote')} hint={t('growth.ops.rejectNoteHint')}>
                  {(id) => <Input id={id} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder={t('growth.ops.rejectNotePh')} />}
                </Field>
                <div className="flex justify-end gap-2">
                  <Button size="xs" variant="ghost" onClick={() => setRejecting(null)}>{t('action.cancel')}</Button>
                  <Button size="xs" variant="danger" disabled={note.trim().length < 3} loading={busyId === d.id} onClick={() => { onReview(d, 'REJECTED', note.trim()); setRejecting(null); }}>{t('growth.ops.sendBack')}</Button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {older.length > 0 && (
        <div>
          <button type="button" className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-500 hover:underline" onClick={() => setShowOld((v) => !v)}>
            <History className="h-3.5 w-3.5" />{t('growth.ops.olderCopies', { n: older.length })}
          </button>
          {showOld && (
            <ul className="mt-2 space-y-1.5">
              {older.map((d) => (
                <li key={d.id} className="flex items-center gap-2 text-xs text-ink-500">
                  <a href={d.url} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 font-medium text-turtle-700 hover:underline dark:text-lime-300"><ExternalLink className="h-3 w-3 shrink-0" /><span className="truncate">{t(`growth.doc.${d.type}`)}</span></a>
                  <span>· {dateTime(d.createdAt)}</span>
                  <DocStatusBadge status={d.status} />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Preview({ doc }: { doc: AppDocument | null }) {
  const box = 'grid h-20 w-20 shrink-0 place-items-center overflow-hidden rounded-xl bg-ink-100 text-ink-400 dark:bg-ink-800 sm:h-24 sm:w-24';
  if (!doc) return <span className={cn(box, 'border border-dashed border-ink-200 dark:border-ink-700')}><FileText className="h-6 w-6" /></span>;
  return (
    <a href={doc.url} target="_blank" rel="noreferrer" className={cn(box, 'ring-turtle-500 hover:ring-2')} title={doc.url}>
      {isImage(doc.mimeType) ? <img src={doc.url} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="flex flex-col items-center gap-1 text-red-600"><FileText className="h-7 w-7" /><span className="text-[10px] font-bold">PDF</span></span>}
    </a>
  );
}

/** Internal note box for the reviewer timeline. */
export function NoteComposer({ onAdd, busy }: { onAdd: (body: string) => Promise<unknown>; busy?: boolean }) {
  const { t } = useI18n();
  const [body, setBody] = useState('');
  return (
    <form
      className="space-y-2"
      onSubmit={async (e) => {
        e.preventDefault();
        if (body.trim().length < 2) return;
        try {
          await onAdd(body.trim());
          setBody('');
        } catch {
          /* toast shown by the caller */
        }
      }}
    >
      <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} placeholder={t('growth.ops.notePh')} aria-label={t('growth.ops.addNote')} className="min-h-[64px]" />
      <div className="flex justify-end">
        <Button type="submit" size="sm" variant="outline" icon={<StickyNote className="h-4 w-4" />} loading={busy} disabled={body.trim().length < 2}>{t('growth.ops.addNote')}</Button>
      </div>
    </form>
  );
}

/** Compact paper progress for list rows and board cards. */
export function DocsProgress({ accepted, required, rejected, missing }: { accepted: number; required: number; rejected: number; missing: number }) {
  const { t } = useI18n();
  const tone = rejected ? 'text-red-600 dark:text-red-400' : accepted === required ? 'text-turtle-700 dark:text-turtle-400' : 'text-ink-500';
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-medium', tone)} title={t('growth.ops.docsTitle', { accepted, required, rejected, missing })}>
      <FileText className="h-3.5 w-3.5" />
      <span className="ltr">{accepted}/{required}</span>
      {rejected > 0 && <span>· {t('growth.ops.nRejected', { n: rejected })}</span>}
      {missing > 0 && !rejected && <span>· {t('growth.ops.nMissing', { n: missing })}</span>}
    </span>
  );
}
