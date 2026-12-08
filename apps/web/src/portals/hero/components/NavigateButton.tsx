import { useState, type ReactNode } from 'react';
import { Check, MapPin, Navigation2, Smile } from 'lucide-react';
import { cn } from '@/lib/cn';
import { haptic } from '@/lib/feedback';
import { useI18n } from '@/i18n';
import { Sheet } from './kit';
import { setPrefs, usePrefs, type NavApp } from '../lib/prefs';
import { availableNavApps, externalLinkProps, navUrl, type NavTarget } from '../lib/navigation';

/** Small brand-coloured tile for each navigation app (no third-party logos bundled). */
export function NavAppIcon({ app, className }: { app: NavApp; className?: string }) {
  const tile = {
    google: 'bg-white text-[#1a73e8] ring-1 ring-ink-200',
    waze: 'bg-[#33ccff] text-ink-950',
    apple: 'bg-ink-900 text-white dark:bg-ink-700',
  }[app];
  const Icon = app === 'google' ? MapPin : app === 'waze' ? Smile : Navigation2;
  return (
    <span className={cn('grid h-11 w-11 shrink-0 place-items-center rounded-xl', tile, className)} aria-hidden>
      <Icon className="h-6 w-6" strokeWidth={2.4} />
    </span>
  );
}

/** The remembered app if it can be used on this device. */
export function useNavApp(): NavApp | null {
  const { navApp } = usePrefs();
  return navApp && availableNavApps().includes(navApp) ? navApp : null;
}

/**
 * "Directions" button: opens the remembered navigation app directly, otherwise a small chooser
 * (Google Maps, Waze, Apple Maps on iOS) with "remember my choice". Style it like any button.
 */
export function NavigateButton({ target, className, children, disabledClassName = 'pointer-events-none opacity-40' }: { target: NavTarget | null; className: string; children: ReactNode; disabledClassName?: string }) {
  const app = useNavApp();
  const [open, setOpen] = useState(false);
  if (!target) return <span className={cn(className, disabledClassName)} aria-disabled="true">{children}</span>;
  if (app)
    return (
      <a {...externalLinkProps(navUrl(app, target))} className={className} onClick={() => haptic('tap')}>
        {children}
      </a>
    );
  return (
    <>
      <button type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {children}
      </button>
      <NavChooser open={open} onClose={() => setOpen(false)} target={target} />
    </>
  );
}

export function NavChooser({ open, onClose, target }: { open: boolean; onClose: () => void; target: NavTarget }) {
  const { t } = useI18n();
  const [remember, setRemember] = useState(true);
  const apps = availableNavApps();
  return (
    <Sheet open={open} onClose={onClose} title={t('hero.nav.chooseTitle')} subtitle={target.lat == null ? t('hero.nav.noPin') : undefined}>
      <div className="space-y-2 pb-3">
        {apps.map((app) => (
          <a
            key={app}
            {...externalLinkProps(navUrl(app, target))}
            onClick={() => {
              haptic('tap');
              if (remember) setPrefs({ navApp: app });
              // Let the link open, then close the sheet (the page stays behind the map app).
              window.setTimeout(onClose, 0);
            }}
            className="flex min-h-[64px] items-center gap-3 rounded-2xl bg-ink-50 px-3 text-start font-bold text-ink-900 ring-1 ring-inset ring-ink-100 active:scale-[.99] dark:bg-ink-800 dark:text-white dark:ring-ink-700"
          >
            <NavAppIcon app={app} />
            <span className="flex-1 text-base">{t(`hero.nav.app.${app}`)}</span>
          </a>
        ))}
        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          onClick={() => setRemember((r) => !r)}
          className="flex min-h-[52px] w-full items-center gap-3 rounded-2xl px-1 text-start text-sm font-semibold text-ink-700 dark:text-ink-200"
        >
          <span className={cn('grid h-6 w-6 shrink-0 place-items-center rounded-md ring-2 ring-inset', remember ? 'bg-turtle-600 text-white ring-turtle-600' : 'ring-ink-300 dark:ring-ink-600')}>
            {remember && <Check className="h-4 w-4" strokeWidth={3} />}
          </span>
          <span className="flex-1">
            {t('hero.nav.remember')}
            <span className="block text-xs font-normal text-ink-500">{t('hero.nav.rememberHint')}</span>
          </span>
        </button>
      </div>
    </Sheet>
  );
}
