import { lazy, Suspense } from 'react';
import { Link, Navigate, Route, Routes } from 'react-router-dom';
import { Lightbulb, Undo2 } from 'lucide-react'; // v1.2 customer
import { BarChart3, Boxes, Code2, ArrowDownToLine, Package, PackageCheck, Warehouse, FileWarning, Headphones, LayoutDashboard, Link2, PackagePlus, PackageSearch, Settings, Upload, Users, Wallet } from 'lucide-react';
import { Plug } from 'lucide-react'; // store integrations hub
import { AppShell, type NavGroup } from '@/components/layout/AppShell';
import { Button, PageLoader } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { useI18n } from '@/i18n';
import './i18n';
import '@/features/expansion/i18n'; // v1.2 expansion
import { BrandPwa, InstallCard } from '@/features/expansion/pwa/BrandPwa';

const p = {
  Dashboard: lazy(() => import('./pages/DashboardPage')),
  Orders: lazy(() => import('./pages/OrdersPage')),
  OrderDetail: lazy(() => import('./pages/OrderDetailPage')),
  NewOrder: lazy(() => import('./pages/NewOrderPage')),
  Bulk: lazy(() => import('./pages/BulkUploadPage')),
  Labels: lazy(() => import('./pages/LabelsPage')),
  Pickups: lazy(() => import('./pages/PickupsPage')),
  Wallet: lazy(() => import('./pages/WalletPage')),
  SettlementDetail: lazy(() => import('./pages/SettlementDetailPage')),
  Analytics: lazy(() => import('./pages/AnalyticsPage')),
  Tickets: lazy(() => import('./pages/TicketsPage')),
  TicketDetail: lazy(() => import('./pages/TicketDetailPage')),
  Team: lazy(() => import('./pages/TeamPage')),
  Developers: lazy(() => import('./pages/DevelopersPage')),
  Integrations: lazy(() => import('@/features/integrations/IntegrationsHubPage')),
  IntegrationDetail: lazy(() => import('@/features/integrations/ConnectionDetailPage')),
  Settings: lazy(() => import('./pages/SettingsPage')),
  Notifications: lazy(() => import('./pages/NotificationsPage')),
  Profile: lazy(() => import('./pages/ProfilePage')),
  Claims: lazy(() => import('./pages/ClaimsPage')),
  OrderLinks: lazy(() => import('./pages/OrderLinksPage')),
  Returns: lazy(() => import('@/features/customer/brand/BrandReturnsPage')), // v1.2 customer
  Insights: lazy(() => import('@/features/customer/brand/BrandInsightsPage')), // v1.2 customer
  // v1.2 expansion — fulfilment
  Products: lazy(() => import('@/features/expansion/brand/ProductsPage')),
  Stock: lazy(() => import('@/features/expansion/brand/StockPage')),
  Inbound: lazy(() => import('@/features/expansion/brand/InboundPage')),
  Fulfilment: lazy(() => import('@/features/expansion/brand/FulfilmentPage')),
  CustomIntegrations: lazy(() => import('./pages/integrations/custom/CustomIntegrationsPage')), // universal connector
  // Store plugin, website widgets and the API guide
  WordPress: lazy(() => import('./pages/integrations/wordpress/WordPressPage')),
  Widgets: lazy(() => import('./pages/integrations/widgets/WidgetsPage')),
  ApiGuide: lazy(() => import('./pages/integrations/developer/ApiGuidePage')),
};

export default function BrandApp() {
  const { t } = useI18n();
  const { me } = useAuth();
  const nav: NavGroup[] = [
    {
      items: [
        { to: '/brand', end: true, label: t('brand.nav.dashboard'), icon: <LayoutDashboard /> },
        { to: '/brand/orders', end: true, label: t('brand.nav.orders'), icon: <PackageSearch />, permission: 'orders.read' },
        { to: '/brand/orders/new', label: t('brand.nav.newOrder'), icon: <PackagePlus />, permission: 'orders.create' },
        { to: '/brand/orders/bulk', label: t('brand.nav.bulk'), icon: <Upload />, permission: 'orders.create' },
        { to: '/brand/pickups', label: t('brand.nav.pickups'), icon: <Boxes />, permission: 'pickups.read' },
        { to: '/brand/order-links', label: t('brand.nav.orderLinks'), icon: <Link2 />, permission: 'orders.create' },
      ],
    },
    // v1.2 expansion — fulfilment
    {
      label: t('exp.nav.group'),
      items: [
        { to: '/brand/fulfilment', label: t('exp.nav.fulfilment'), icon: <PackageCheck />, permission: 'orders.read' },
        { to: '/brand/products', label: t('exp.nav.products'), icon: <Package />, permission: 'orders.read' },
        { to: '/brand/stock', label: t('exp.nav.stock'), icon: <Warehouse />, permission: 'orders.read' },
        { to: '/brand/inbound', label: t('exp.nav.inbound'), icon: <ArrowDownToLine />, permission: 'orders.read' },
      ],
    },
    {
      label: t('brand.nav.group.business'),
      items: [
        { to: '/brand/wallet', label: t('brand.nav.wallet'), icon: <Wallet />, permission: 'finance.read' },
        { to: '/brand/analytics', label: t('brand.nav.analytics'), icon: <BarChart3 />, permission: 'analytics.read' },
        { to: '/brand/insights', label: t('brand.nav.insights'), icon: <Lightbulb />, permission: 'analytics.read' }, // v1.2 customer
        { to: '/brand/support', label: t('brand.nav.support'), icon: <Headphones />, permission: 'tickets.read' },
        { to: '/brand/claims', label: t('brand.nav.claims'), icon: <FileWarning />, permission: 'tickets.read' },
        { to: '/brand/returns', label: t('brand.nav.returns'), icon: <Undo2 />, permission: 'orders.read' }, // v1.2 customer
      ],
    },
    {
      label: t('brand.nav.group.account'),
      items: [
        { to: '/brand/team', label: t('brand.nav.team'), icon: <Users />, permission: 'users.read' },
        { to: '/brand/integrations', label: t('brand.nav.integrations'), icon: <Plug />, permission: 'integrations.manage' },
        { to: '/brand/developers', label: t('brand.nav.developers'), icon: <Code2 />, permission: 'integrations.manage' },
        { to: '/brand/settings', label: t('brand.nav.settings'), icon: <Settings /> },
      ],
    },
  ];
  const pending = me?.brand?.status === 'PENDING';
  return (
    <AppShell
      accent="ink"
      nav={nav}
      title={me?.brand?.name ?? t('portal.brand')}
      profilePath="/brand/profile"
      notificationsPath="/brand/notifications"
      headerExtra={
        <Link to="/brand/orders/new" className="hidden sm:inline-block">
          <Button size="sm" icon={<PackagePlus className="h-4 w-4" />}>{t('brand.nav.newOrder')}</Button>
        </Link>
      }
    >
      {pending && (
        <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <p className="font-semibold">{t('brand.pending.title')}</p>
          <p className="mt-0.5">{t('brand.pending.body')}</p>
        </div>
      )}
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route index element={<><InstallCard /><p.Dashboard /></>} />
          <Route path="orders" element={<p.Orders />} />
          <Route path="orders/new" element={<p.NewOrder />} />
          <Route path="orders/bulk" element={<p.Bulk />} />
          <Route path="orders/labels" element={<p.Labels />} />
          <Route path="orders/:id" element={<p.OrderDetail />} />
          <Route path="pickups" element={<p.Pickups />} />
          <Route path="wallet" element={<p.Wallet />} />
          <Route path="wallet/settlements/:id" element={<p.SettlementDetail />} />
          <Route path="analytics" element={<p.Analytics />} />
          <Route path="support" element={<p.Tickets />} />
          <Route path="support/:id" element={<p.TicketDetail />} />
          <Route path="team" element={<p.Team />} />
          <Route path="developers" element={<p.Developers />} />
          <Route path="integrations" element={<p.Integrations />} />
          <Route path="integrations/connections/:id" element={<p.IntegrationDetail />} />
          <Route path="settings" element={<p.Settings />} />
          <Route path="notifications" element={<p.Notifications />} />
          <Route path="profile" element={<p.Profile />} />
          <Route path="claims" element={<p.Claims />} />
          <Route path="order-links" element={<p.OrderLinks />} />
          <Route path="returns" element={<p.Returns />} /> {/* v1.2 customer */}
          <Route path="insights" element={<p.Insights />} /> {/* v1.2 customer */}
          <Route path="products" element={<p.Products />} />
          <Route path="stock" element={<p.Stock />} />
          <Route path="inbound" element={<p.Inbound />} />
          <Route path="fulfilment" element={<p.Fulfilment />} />
          <Route path="integrations/custom" element={<p.CustomIntegrations />} /> {/* universal connector */}
          <Route path="integrations/custom/:id" element={<p.CustomIntegrations />} />
          <Route path="integrations/wordpress" element={<p.WordPress />} />
          <Route path="integrations/widgets" element={<p.Widgets />} />
          <Route path="integrations/api-guide" element={<p.ApiGuide />} />
          <Route path="*" element={<Navigate to="/brand" replace />} />
        </Routes>
      </Suspense>
      <BrandPwa />
    </AppShell>
  );
}
