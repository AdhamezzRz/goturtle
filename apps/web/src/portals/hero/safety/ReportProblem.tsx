import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Ambulance, Bike, CarFront, CircleHelp, HeartPulse, ImagePlus, LoaderCircle, MapPinOff, MessageSquareWarning, PackageX, ShieldAlert, Siren, Trash2, UserX,
} from 'lucide-react';
import { toast } from 'sonner';
import { INCIDENT_PRIORITY, REPORTABLE_INCIDENT_TYPES, type IncidentType } from '@goturtle/shared';
import { api, ApiError, uploadFile } from '@/lib/api';
import { cn } from '@/lib/cn';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Textarea } from '@/components/ui';
import { Sheet } from '../components/kit';
import { downscaleImage } from '../lib/media';
import { currentPosition } from '../lib/geo';
import { capturePhoto } from '@/features/expansion/native/camera';
import { useSafetyContacts } from './SosButton';
import { DEFAULT_CONTACTS, newClientRef, type HeroIncident } from './types';

export const INCIDENT_ICONS: Record<IncidentType, ReactNode> = {
  SOS: <Siren />,
  ACCIDENT: <CarFront />,
  ROBBERY: <ShieldAlert />,
  HEALTH: <HeartPulse />,
  CUSTOMER_AGGRESSIVE: <UserX />,
  VEHICLE_BREAKDOWN: <Bike />,
  PARCEL_DAMAGED: <PackageX />,
  ADDRESS_PROBLEM: <MapPinOff />,
  OTHER: <CircleHelp />,
};

const TONE: Record<'URGENT' | 'HIGH' | 'MEDIUM', string> = {
  URGENT: 'bg-red-50 text-red-600 dark:bg-red-950 dark:text-red-300',
  HIGH: 'bg-amber-50 text-amber-600 dark:bg-amber-950 dark:text-amber-300',
  MEDIUM: 'bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300',
};

/** "Report a problem" entry point (stop page / Me page): a full-width button that opens the sheet. */
export function ReportProblemButton({ orderId, className }: { orderId?: string; className?: string }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          'flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-ink-200 bg-white px-4 text-sm font-bold text-ink-700 shadow-card active:scale-[.99] dark:border-ink-700 dark:bg-ink-900 dark:text-ink-200',
          className,
        )}
      >
        <MessageSquareWarning className="h-5 w-5 text-amber-600" />
        {t('hero.report.button')}
      </button>
      <ReportProblemSheet open={open} onClose={() => setOpen(false)} orderId={orderId} />
    </>
  );
}

export function ReportProblemSheet({ open, onClose, orderId }: { open: boolean; onClose: () => void; orderId?: string }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const contacts = useSafetyContacts().data ?? DEFAULT_CONTACTS;
  const [type, setType] = useState<IncidentType | null>(null);
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<{ url: string | null; preview: string; busy: boolean } | null>(null);
  const [sending, setSending] = useState(false);
  const [noteError, setNoteError] = useState(false);
  const clientRef = useRef(newClientRef());
  const input = useRef<HTMLInputElement>(null);

  // A fresh report every time the sheet opens (the clientRef makes "send" safe to tap again).
  useEffect(() => {
    if (!open) return;
    setType(null);
    setNote('');
    setPhoto(null);
    setNoteError(false);
    clientRef.current = newClientRef();
  }, [open]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    const preview = URL.createObjectURL(file);
    setPhoto({ url: null, preview, busy: true });
    try {
      const res = await uploadFile(await downscaleImage(file), 'ticket_attachment');
      setPhoto({ url: res.url, preview, busy: false });
    } catch (err) {
      toast.error(errorMessage(err));
      setPhoto(null);
    } finally {
      if (input.current) input.current.value = '';
    }
  };

  const send = async () => {
    if (!type) return;
    if (type === 'OTHER' && !note.trim()) {
      setNoteError(true);
      return;
    }
    setSending(true);
    try {
      const pos = await currentPosition(2_500);
      const res = await api<HeroIncident>('/hero/incidents', {
        method: 'POST',
        body: {
          type, orderId, note: note.trim() || undefined, photoUrl: photo?.url ?? undefined, clientRef: clientRef.current,
          ...(pos ? { lat: Math.round(pos.lat * 1e6) / 1e6, lng: Math.round(pos.lng * 1e6) / 1e6 } : {}),
        },
      });
      qc.setQueryData<{ data: HeroIncident[] }>(['hero', 'incidents'], (old) => ({ data: [res, ...(old?.data ?? []).filter((x) => x.id !== res.id)] }));
      void qc.invalidateQueries({ queryKey: ['hero', 'incidents'] });
      toast.success(t('hero.report.sent'), { description: t('hero.report.sentHint', { code: res.code }) });
      onClose();
    } catch (err) {
      toast.error(err instanceof ApiError && err.status === 0 ? t('hero.report.offline') : errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const urgent = type ? INCIDENT_PRIORITY[type] === 'URGENT' : false;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      tall={!!type}
      title={t('hero.report.title')}
      subtitle={type ? t(`hero.inc.type.${type}`) : t('hero.report.pick')}
      footer={
        type ? (
          <div className="grid grid-cols-[1fr_2fr] gap-2 pb-3">
            <Button variant="outline" size="lg" onClick={() => setType(null)}>{t('action.back')}</Button>
            <Button size="lg" loading={sending} disabled={!!photo?.busy} onClick={() => void send()}>{t('hero.report.send')}</Button>
          </div>
        ) : undefined
      }
    >
      {!type ? (
        <div className="grid grid-cols-2 gap-3 pb-3">
          {REPORTABLE_INCIDENT_TYPES.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setType(k)}
              className="flex min-h-[96px] flex-col items-start justify-between gap-2 rounded-2xl border border-ink-100 bg-white p-3 text-start shadow-card active:scale-[.98] dark:border-ink-800 dark:bg-ink-900"
            >
              <span className={cn('grid h-11 w-11 place-items-center rounded-xl [&>svg]:h-6 [&>svg]:w-6', TONE[INCIDENT_PRIORITY[k]])}>{INCIDENT_ICONS[k]}</span>
              <span className="text-sm font-bold leading-snug text-ink-900 dark:text-white">{t(`hero.inc.type.${k}`)}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-4 pb-3">
          {urgent && (
            <div className="rounded-2xl bg-red-50 p-4 ring-1 ring-red-200 dark:bg-red-950 dark:ring-red-900">
              <p className="text-sm font-bold text-red-800 dark:text-red-200">{t('hero.report.urgentHint')}</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <a href={`tel:${contacts.policeNumber}`} className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-bold text-white">
                  <Siren className="h-5 w-5" /> {t('hero.sos.police')} <span className="ltr">{contacts.policeNumber}</span>
                </a>
                <a href={`tel:${contacts.ambulanceNumber}`} className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-red-600 text-sm font-bold text-white">
                  <Ambulance className="h-5 w-5" /> {t('hero.sos.ambulance')} <span className="ltr">{contacts.ambulanceNumber}</span>
                </a>
              </div>
            </div>
          )}
          <div>
            <label htmlFor="report-note" className="mb-1.5 block text-sm font-medium text-ink-700 dark:text-ink-200">
              {t('hero.report.note')}
              {type === 'OTHER' ? <span className="ms-0.5 text-red-500">*</span> : <span className="ms-1 text-xs font-normal text-ink-400">({t('hero.optional')})</span>}
            </label>
            <Textarea
              id="report-note"
              rows={4}
              maxLength={1000}
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setNoteError(false);
              }}
              placeholder={t(`hero.report.placeholder.${type}`)}
              aria-invalid={noteError || undefined}
              className={cn('text-base', noteError && 'border-red-400 ring-1 ring-red-300')}
            />
            {noteError && <p className="mt-1 text-sm font-medium text-red-600">{t('error.NOTE_REQUIRED')}</p>}
          </div>
          <div>
            <p className="mb-1.5 text-sm font-medium text-ink-700 dark:text-ink-200">
              {t('hero.report.photo')} <span className="ms-1 text-xs font-normal text-ink-400">({t('hero.optional')})</span>
            </p>
            <input ref={input} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} />
            {photo ? (
              <div className="relative overflow-hidden rounded-2xl ring-1 ring-ink-200 dark:ring-ink-700">
                <img src={photo.preview} alt={t('hero.report.photo')} className="h-40 w-full object-cover" />
                {photo.busy ? (
                  <div className="absolute inset-0 grid place-items-center bg-ink-950/50 text-sm font-semibold text-white">
                    <span className="flex items-center gap-2"><LoaderCircle className="h-5 w-5 animate-spin" /> {t('hero.photo.uploading')}</span>
                  </div>
                ) : (
                  <button type="button" onClick={() => setPhoto(null)} aria-label={t('action.delete')} className="absolute end-2 top-2 grid h-11 w-11 place-items-center rounded-full bg-white/90 text-red-600 shadow">
                    <Trash2 className="h-5 w-5" />
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => capturePhoto(() => input.current?.click(), (f) => void pick(f))}
                className="flex h-24 w-full flex-col items-center justify-center gap-1 rounded-2xl border-2 border-dashed border-ink-200 text-sm font-semibold text-ink-500 hover:border-turtle-400 hover:text-turtle-700 dark:border-ink-700"
              >
                <ImagePlus className="h-7 w-7" />
                {t('hero.photo.take')}
              </button>
            )}
          </div>
          <p className="text-xs text-ink-500">{t('hero.report.privacy')}</p>
        </div>
      )}
    </Sheet>
  );
}
