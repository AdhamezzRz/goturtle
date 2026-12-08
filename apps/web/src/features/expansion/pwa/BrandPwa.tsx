import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { toast } from 'sonner';
import { Download, LayoutDashboard, PackageCheck, PackagePlus, PackageSearch, Share, SquarePlus, Warehouse, X } from 'lucide-react';
import type { Permission } from '@goturtle/shared';
import { cn } from '@/lib/cn';
import { useAuth } from '@/lib/auth';
import { useI18n } from '@/i18n';
import { Button, IconButton, Modal } from '@/components/ui';
import { PushToggle } from '@/features/intake/push/PushToggle';
import { dismissInstall, useBrandManifest, useInstall } from './install';
import '../i18n';

/** Everything the installable brand app adds to the brand portal: manifest, install card, bottom nav, connectivity toasts. */
export function BrandPwa() {
  useBrandManifest();
  useConnectivityToasts();
  return <BrandBottomNav />;
}

/** Install card shown on the brand dashboard until installed or dismissed (comes back after two weeks). */
export function InstallCard() {
  const { t } = useI18n();
  const install = useInstall();
  const [how, setHow] = useState(false);
  if (!install.offer) return null;
  const onInstall = async () => {
    if (install.canPrompt) {
      if (await install.prompt()) toast.success(t('exp.pwa.installed'));
    } else setHow(true);
  };
  return (
    <div className="mb-5 flex items-start gap-3 rounded-2xl border border-turtle-200 bg-turtle-50 p-4 dark:border-turtle-900 dark:bg-turtle-950/60">
      <img src="/icon-192.png" alt="" className="h-11 w-11 shrink-0 rounded-xl" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-ink-900 dark:text-white">{t('exp.pwa.installTitle')}</p>
        <p className="mt-0.5 text-sm text-ink-600 dark:text-ink-300">{t('exp.pwa.installBody')}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" icon={install.canPrompt ? <Download className="h-4 w-4" /> : <Share className="h-4 w-4" />} onClick={() => void onInstall()}>
            {install.canPrompt ? t('exp.pwa.install') : t('exp.pwa.how')}
          </Button>
          <Button size="sm" variant="ghost" onClick={dismissInstall}>{t('exp.pwa.later')}</Button>
        </div>
      </div>
      <IconButton size="sm" variant="ghost" label={t('exp.pwa.later')} icon={<X className="h-4 w-4" />} onClick={dismissInstall} />
      <IosSteps open={how} onClose={() => setHow(false)} />
    </div>
  );
}

function IosSteps({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const steps: Array<{ icon: ReactNode; text: string }> = [
    { icon: <span className="font-display text-sm font-bold">1</span>, text: t('exp.pwa.ios1') },
    { icon: <Share className="h-4 w-4" />, text: t('exp.pwa.ios2') },
    { icon: <SquarePlus className="h-4 w-4" />, text: t('exp.pwa.ios3') },
  ];
  return (
    <Modal open={open} onClose={onClose} size="sm" title={t('exp.pwa.iosTitle')} footer={<Button onClick={onClose}>{t('action.close')}</Button>}>
      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={i} className="flex items-center gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300">{s.icon}</span>
            <span className="text-sm text-ink-700 dark:text-ink-200">{s.text}</span>
          </li>
        ))}
      </ol>
      <p className="mt-5 mb-2 text-sm font-medium text-ink-700 dark:text-ink-200">{t('exp.pwa.alerts')}</p>
      <PushToggle compact />
    </Modal>
  );
}

const ITEMS: Array<{ to: string; end?: boolean; key: string; icon: ReactNode; permission?: Permission; primary?: boolean }> = [
  { to: '/brand', end: true, key: 'exp.nav.home', icon: <LayoutDashboard /> },
  { to: '/brand/orders', end: true, key: 'exp.nav.orders', icon: <PackageSearch />, permission: 'orders.read' },
  { to: '/brand/orders/new', key: 'exp.nav.new', icon: <PackagePlus />, permission: 'orders.create', primary: true },
  { to: '/brand/fulfilment', key: 'exp.nav.fulfilment', icon: <PackageCheck />, permission: 'orders.read' },
  { to: '/brand/stock', key: 'exp.nav.stock', icon: <Warehouse />, permission: 'orders.read' },
];

/** Thumb-reach navigation for phones (the sidebar takes over from lg). */
function BrandBottomNav() {
  const { t } = useI18n();
  const { can } = useAuth();
  const items = ITEMS.filter((i) => !i.permission || can(i.permission));
  return (
    <>
      <div aria-hidden className="h-20 lg:hidden" />
      <nav aria-label={t('exp.nav.mobile')} className="fixed inset-x-0 bottom-0 z-30 border-t border-ink-100 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur dark:border-ink-800 dark:bg-ink-950/95 lg:hidden">
        <ul className="mx-auto flex max-w-lg items-stretch justify-around">
          {items.map((i) => (
            <li key={i.to} className="flex-1">
              <NavLink
                to={i.to}
                end={i.end}
                className={({ isActive }) => cn(
                  'flex h-16 flex-col items-center justify-center gap-1 text-[11px] font-medium [&_svg]:h-5 [&_svg]:w-5',
                  i.primary ? 'text-turtle-700 dark:text-turtle-300' : isActive ? 'text-turtle-700 dark:text-turtle-300' : 'text-ink-500 dark:text-ink-400',
                )}
              >
                {i.primary ? <span className="-mt-5 grid h-12 w-12 place-items-center rounded-2xl bg-turtle-600 text-white shadow-lg shadow-turtle-600/30 [&_svg]:h-6 [&_svg]:w-6">{i.icon}</span> : i.icon}
                <span className="max-w-full truncate px-1">{t(i.key)}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}

/** "Back online" after an outage (the shell already shows the offline strip). */
function useConnectivityToasts() {
  const { t } = useI18n();
  const wasOffline = useRef(typeof navigator !== 'undefined' && !navigator.onLine);
  useEffect(() => {
    const off = () => { wasOffline.current = true; };
    const on = () => { if (wasOffline.current) toast.success(t('exp.pwa.back')); wasOffline.current = false; };
    window.addEventListener('offline', off);
    window.addEventListener('online', on);
    return () => { window.removeEventListener('offline', off); window.removeEventListener('online', on); };
  }, [t]);
}
