import type { ReactNode } from 'react';
import { CircleHelp, Contrast, Navigation, Smartphone, SkipForward, Type, Vibrate, Volume2 } from 'lucide-react';
import { cn } from '@/lib/cn';
import { feedback } from '@/lib/feedback';
import { useI18n } from '@/i18n';
import { Panel } from './kit';
import { NavAppIcon } from './NavigateButton';
import { setPrefs, usePrefs, type NavApp, type TextSize } from '../lib/prefs';
import { availableNavApps } from '../lib/navigation';

/** Me → Settings: on-the-road preferences of this phone (navigation app, screen, feedback, display). */
export function RouteSettings() {
  const { t } = useI18n();
  const p = usePrefs();
  const apps = availableNavApps();
  const navValue: NavApp | 'ask' = p.navApp && apps.includes(p.navApp) ? p.navApp : 'ask';
  return (
    <div className="space-y-2">
      <Panel className="p-0">
        <div className="px-4 pb-3 pt-4">
          <p className="flex items-center gap-3 text-sm font-semibold text-ink-800 dark:text-ink-100">
            <Tile><Navigation /></Tile>
            {t('hero.nav.setting')}
          </p>
          <div className="mt-3 grid gap-2" style={{ gridTemplateColumns: `repeat(${apps.length + 1}, minmax(0, 1fr))` }} role="radiogroup" aria-label={t('hero.nav.setting')}>
            {(['ask', ...apps] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={navValue === v}
                onClick={() => setPrefs({ navApp: v === 'ask' ? null : v })}
                className={cn(
                  'flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-2xl px-1 text-center text-xs font-bold ring-2 ring-inset transition',
                  navValue === v ? 'bg-turtle-50 text-turtle-800 ring-turtle-600 dark:bg-turtle-950 dark:text-turtle-200' : 'bg-white text-ink-700 ring-ink-100 dark:bg-ink-900 dark:text-ink-200 dark:ring-ink-700',
                )}
              >
                {v === 'ask' ? (
                  <span className="grid h-9 w-9 place-items-center rounded-xl bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300"><CircleHelp className="h-5 w-5" /></span>
                ) : (
                  <NavAppIcon app={v} className="h-9 w-9 [&>svg]:h-5 [&>svg]:w-5" />
                )}
                <span className="line-clamp-2 leading-tight">{v === 'ask' ? t('hero.nav.ask') : t(`hero.nav.app.${v}`)}</span>
              </button>
            ))}
          </div>
        </div>
      </Panel>

      <Panel className="divide-y divide-ink-100 p-0 dark:divide-ink-800">
        <Toggle icon={<Smartphone />} label={t('hero.prefs.keepAwake')} hint={t('hero.prefs.keepAwakeHint')} checked={p.keepAwake} onChange={(v) => setPrefs({ keepAwake: v })} />
        <Toggle
          icon={<Vibrate />}
          label={t('hero.prefs.vibration')}
          checked={p.vibration}
          onChange={(v) => {
            setPrefs({ vibration: v });
            if (v) feedback('success', { sound: false });
          }}
        />
        <Toggle
          icon={<Volume2 />}
          label={t('hero.prefs.sounds')}
          checked={p.sounds}
          onChange={(v) => {
            setPrefs({ sounds: v });
            if (v) feedback('success');
          }}
        />
        <Toggle icon={<SkipForward />} label={t('hero.prefs.autoAdvance')} hint={t('hero.prefs.autoAdvanceHint')} checked={p.autoAdvance} onChange={(v) => setPrefs({ autoAdvance: v })} />
        <Toggle icon={<Contrast />} label={t('hero.prefs.highContrast')} hint={t('hero.prefs.highContrastHint')} checked={p.highContrast} onChange={(v) => setPrefs({ highContrast: v })} />
      </Panel>

      <Panel>
        <p className="flex items-center gap-3 text-sm font-semibold text-ink-800 dark:text-ink-100">
          <Tile><Type /></Tile>
          {t('hero.prefs.textSize')}
        </p>
        <div className="mt-3 grid grid-cols-3 gap-2" role="radiogroup" aria-label={t('hero.prefs.textSize')}>
          {(['normal', 'large', 'xl'] as TextSize[]).map((v, i) => (
            <button
              key={v}
              type="button"
              role="radio"
              aria-checked={p.textSize === v}
              onClick={() => setPrefs({ textSize: v })}
              className={cn(
                'flex min-h-[64px] flex-col items-center justify-center rounded-2xl px-1 font-bold ring-2 ring-inset transition',
                p.textSize === v ? 'bg-turtle-50 text-turtle-800 ring-turtle-600 dark:bg-turtle-950 dark:text-turtle-200' : 'bg-white text-ink-700 ring-ink-100 dark:bg-ink-900 dark:text-ink-200 dark:ring-ink-700',
              )}
            >
              <span aria-hidden style={{ fontSize: `${16 + i * 4}px`, lineHeight: 1.1 }}>{t('hero.prefs.textSample')}</span>
              <span className="mt-1 text-[11px] font-semibold">{t(`hero.prefs.text.${v}`)}</span>
            </button>
          ))}
        </div>
      </Panel>
    </div>
  );
}

function Tile({ children }: { children: ReactNode }) {
  return <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-ink-100 text-ink-600 dark:bg-ink-800 dark:text-ink-300 [&>svg]:h-4 [&>svg]:w-4">{children}</span>;
}

/** Whole-row switch (≥ 56 px tall) — easy to hit with a thumb or a glove. */
function Toggle({ icon, label, hint, checked, onChange }: { icon: ReactNode; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex min-h-[60px] w-full items-center gap-3 px-4 py-2.5 text-start">
      <Tile>{icon}</Tile>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-ink-800 dark:text-ink-100">{label}</span>
        {hint && <span className="block text-xs text-ink-500">{hint}</span>}
      </span>
      <span aria-hidden className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors', checked ? 'bg-turtle-600' : 'bg-ink-300 dark:bg-ink-600')}>
        <span className={cn('absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all', checked ? 'start-[22px]' : 'start-0.5')} />
      </span>
    </button>
  );
}
