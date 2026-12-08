import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { CalendarClock, ListChecks, Map, User, Wallet } from 'lucide-react';
import { HeroShell } from '@/components/layout/HeroShell';
import { PageLoader } from '@/components/ui';
import { useI18n } from '@/i18n';
import { HeroHeader } from './HeroHeader';
import './i18n';
import { isNative, routeNativeNotificationTaps } from '@/features/expansion/native'; // v1.2 native hero app adapters (also routes GPS natively)
import { useGeo } from './lib/geo';
import { useHeroDisplay, useRouteWakeLock } from './lib/display';
import { useOutboxSync } from './components/SyncStatus';

const p = {
  Today: lazy(() => import('./pages/TodayPage')),
  Stop: lazy(() => import('./pages/StopPage')),
  Pickup: lazy(() => import('./pages/PickupPage')),
  Map: lazy(() => import('./pages/MapPage')),
  Wallet: lazy(() => import('./pages/WalletPage')),
  Earnings: lazy(() => import('./pages/EarningsPage')),
  Shifts: lazy(() => import('./pages/ShiftsPage')),
  Me: lazy(() => import('./pages/MePage')),
  Achievements: lazy(() => import('./pages/AchievementsPage')),
  // v1.2 growth
  GrowthTraining: lazy(() => import('@/features/growth/hero/HeroTrainingPage')),
  GrowthInvite: lazy(() => import('@/features/growth/hero/HeroInvitePage')),
  Balance: lazy(() => import('@/features/money2/hero/HeroBalancePage')), // v1.2 money
  Advance: lazy(() => import('@/features/money2/hero/HeroAdvancePage')), // v1.2 money
};

export default function HeroApp() {
  const { t } = useI18n();
  const geo = useGeo();
  const navigate = useNavigate();
  useEffect(() => routeNativeNotificationTaps(navigate), [navigate]);
  useRouteWakeLock(isNative() && geo.tracking && !geo.paused); // screen stays on along the route (Me → Settings)
  useHeroDisplay(); // text size + outdoor contrast
  useOutboxSync(); // deliveries / failed attempts saved offline → synced in order
  return (
    <HeroShell
      header={<HeroHeader />}
      offlineNote={t('hero.offline.banner')}
      tabs={[
        { to: '/hero', end: true, label: t('hero.tab.today'), icon: <ListChecks /> },
        { to: '/hero/map', label: t('hero.tab.map'), icon: <Map /> },
        { to: '/hero/wallet', label: t('hero.tab.wallet'), icon: <Wallet /> },
        { to: '/hero/shifts', label: t('hero.tab.shifts'), icon: <CalendarClock /> },
        { to: '/hero/me', label: t('hero.tab.me'), icon: <User /> },
      ]}
    >
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route index element={<p.Today />} />
          <Route path="stops/:orderId" element={<p.Stop />} />
          <Route path="pickups/:id" element={<p.Pickup />} />
          <Route path="map" element={<p.Map />} />
          <Route path="wallet" element={<p.Wallet />} />
          <Route path="earnings" element={<p.Earnings />} />
          <Route path="shifts" element={<p.Shifts />} />
          <Route path="me" element={<p.Me />} />
          <Route path="achievements" element={<p.Achievements />} />
          {/* v1.2 growth */}
          <Route path="training" element={<p.GrowthTraining />} />
          <Route path="invite" element={<p.GrowthInvite />} />
          <Route path="balance" element={<p.Balance />} />{/* v1.2 money */}
          <Route path="advance" element={<p.Advance />} />{/* v1.2 money */}
          <Route path="*" element={<Navigate to="/hero" replace />} />
        </Routes>
      </Suspense>
    </HeroShell>
  );
}
