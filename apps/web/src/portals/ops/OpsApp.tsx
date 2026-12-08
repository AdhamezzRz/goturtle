import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import {
  Banknote, BarChart3, Bike, Boxes, Building2, CalendarClock, Cog, FileClock, Headphones, LayoutDashboard, Map, Network,
  PackageSearch, Plug, Radar, ReceiptText, ScanLine, Server, Tags, Truck, Users, UserSquare2, Wallet,
  Undo2, MessageSquareText, Bot, // v1.2 customer
  Store, // v1.2 market
  Gift, Inbox, UserPlus, // v1.2 growth
  ShieldCheck, FileWarning, Handshake, TrendingUp, HandCoins, QrCode, Warehouse, ArrowLeftRight,
} from 'lucide-react';
import { ArrowDownToLine, Clock, CreditCard, Flame, FileText } from 'lucide-react'; // v1.2 money
import '@/features/money2/i18n'; // v1.2 money (nav labels)
import { AppShell, type NavGroup } from '@/components/layout/AppShell';
import { PageLoader } from '@/components/ui';
import { useI18n } from '@/i18n';
import './i18n';
import '@/features/expansion/i18n'; // v1.2 expansion
import { Siren } from 'lucide-react'; // hero safety
import { SosAlertBanner } from './pages/incidents/SosAlertBanner'; // hero safety
import { IncidentsNavBadge } from './pages/incidents/live'; // hero safety

const p = {
  Dashboard: lazy(() => import('./pages/dashboard/DashboardPage')),
  Live: lazy(() => import('./pages/live/LivePage')),
  Orders: lazy(() => import('./pages/orders/OrdersPage')),
  OrderDetail: lazy(() => import('./pages/orders/OrderDetailPage')),
  NewOrder: lazy(() => import('./pages/orders/NewOrderPage')),
  Labels: lazy(() => import('./pages/orders/LabelsPage')),
  Pickups: lazy(() => import('./pages/pickups/PickupsPage')),
  Dispatch: lazy(() => import('./pages/dispatch/DispatchPage')),
  RunsheetDetail: lazy(() => import('./pages/dispatch/RunsheetDetailPage')),
  HubScan: lazy(() => import('./pages/hub/HubScanPage')),
  Customers: lazy(() => import('./pages/customers/CustomersPage')),
  CustomerDetail: lazy(() => import('./pages/customers/CustomerDetailPage')),
  Tickets: lazy(() => import('./pages/tickets/TicketsPage')),
  TicketDetail: lazy(() => import('./pages/tickets/TicketDetailPage')),
  Network: lazy(() => import('./pages/network/NetworkPage')),
  Pricing: lazy(() => import('./pages/pricing/PricingPage')),
  Analytics: lazy(() => import('./pages/analytics/AnalyticsPage')),
  Heroes: lazy(() => import('./pages/heroes/HeroesPage')),
  HeroDetail: lazy(() => import('./pages/heroes/HeroDetailPage')),
  Shifts: lazy(() => import('./pages/shifts/ShiftsPage')),
  Cash: lazy(() => import('./pages/cash/CashPage')),
  Finance: lazy(() => import('./pages/finance/FinancePage')),
  Settlements: lazy(() => import('./pages/finance/SettlementsPage')),
  SettlementDetail: lazy(() => import('./pages/finance/SettlementDetailPage')),
  Payouts: lazy(() => import('./pages/finance/PayoutsPage')),
  Brands: lazy(() => import('./pages/brands/BrandsPage')),
  BrandDetail: lazy(() => import('./pages/brands/BrandDetailPage')),
  Users: lazy(() => import('./pages/users/UsersPage')),
  Settings: lazy(() => import('./pages/settings/SettingsPage')),
  Integrations: lazy(() => import('./pages/integrations/IntegrationsPage')),
  Audit: lazy(() => import('./pages/audit/AuditPage')),
  System: lazy(() => import('./pages/system/SystemPage')),
  Notifications: lazy(() => import('./pages/account/NotificationsPage')),
  Profile: lazy(() => import('./pages/account/ProfilePage')),
  Integrity: lazy(() => import('./pages/integrity/IntegrityPage')),
  Claims: lazy(() => import('./pages/claims/ClaimsPage')),
  ClaimDetail: lazy(() => import('./pages/claims/ClaimDetailPage')),
  Advances: lazy(() => import('./pages/finance/AdvancesPage')),
  HeroPayouts: lazy(() => import('@/features/money2/ops/HeroPayoutsPage')), // v1.2 money
  EInvoices: lazy(() => import('@/features/money2/ops/EInvoicesPage')), // v1.2 money
  Gateway: lazy(() => import('@/features/money2/ops/GatewayPage')), // v1.2 money
  Surcharges: lazy(() => import('@/features/money2/ops/SurchargesPage')), // v1.2 money
  TimeSlots: lazy(() => import('@/features/money2/ops/TimeSlotsPage')), // v1.2 money
  Collections: lazy(() => import('./pages/finance/CollectionsPage')),
  Partners: lazy(() => import('./pages/partners/PartnersPage')),
  Forecast: lazy(() => import('./pages/forecast/ForecastPage')),
  Returns: lazy(() => import('@/features/customer/ops/OpsReturnsPage')), // v1.2 customer
  Messaging: lazy(() => import('@/features/customer/ops/MessageDeliveryPage')), // v1.2 customer
  Bot: lazy(() => import('@/features/customer/ops/BotSimulatorPage')), // v1.2 customer
  Market: lazy(() => import('@/features/market/MarketListPage')), // v1.2 market
  MarketStudy: lazy(() => import('@/features/market/StudyPage')), // v1.2 market
  // v1.2 growth
  GrowthApplications: lazy(() => import('@/features/growth/ops/ApplicationsPage')),
  GrowthRecruitment: lazy(() => import('@/features/growth/ops/RecruitmentPage')),
  GrowthReferrals: lazy(() => import('@/features/growth/ops/ReferralsPage')),
  // v1.2 expansion — warehouse floor and hub-to-hub transfers
  Warehouse: lazy(() => import('@/features/expansion/ops/WarehousePage')),
  Transfers: lazy(() => import('@/features/expansion/ops/TransfersPage')),
  Manifest: lazy(() => import('@/features/expansion/ops/ManifestPage')),
  // hero safety
  Incidents: lazy(() => import('./pages/incidents/IncidentsPage')),
  IncidentDetail: lazy(() => import('./pages/incidents/IncidentDetailPage')),
};

export default function OpsApp() {
  const { t } = useI18n();
  const nav: NavGroup[] = [
    {
      items: [
        { to: '/ops', end: true, label: t('ops.nav.dashboard'), icon: <LayoutDashboard /> },
        { to: '/ops/live', label: t('ops.nav.live'), icon: <Radar />, permission: 'couriers.track' },
        { to: '/ops/incidents', label: t('ops.nav.incidents'), icon: <Siren />, permission: 'couriers.track', badge: <IncidentsNavBadge /> }, // hero safety
        { to: '/ops/analytics', label: t('ops.nav.analytics'), icon: <BarChart3 />, permission: 'analytics.read' },
        { to: '/ops/market', label: t('ops.nav.market'), icon: <Store />, permission: 'analytics.read' }, // v1.2 market
      ],
    },
    {
      label: t('ops.nav.group.operations'),
      items: [
        { to: '/ops/orders', label: t('ops.nav.orders'), icon: <PackageSearch />, permission: 'orders.read' },
        { to: '/ops/pickups', label: t('ops.nav.pickups'), icon: <Boxes />, permission: 'pickups.read' },
        { to: '/ops/dispatch', label: t('ops.nav.dispatch'), icon: <Truck />, permission: 'runsheets.read' },
        { to: '/ops/hub', label: t('ops.nav.hub'), icon: <ScanLine />, permission: 'hubs.scan' },
        { to: '/ops/transfers', label: t('exp.nav.transfers'), icon: <ArrowLeftRight />, permission: 'orders.read' },
        { to: '/ops/warehouse', label: t('exp.nav.warehouse'), icon: <Warehouse />, permission: 'orders.read' },
        { to: '/ops/customers', label: t('ops.nav.customers'), icon: <UserSquare2 />, permission: 'orders.read' },
        { to: '/ops/tickets', label: t('ops.nav.tickets'), icon: <Headphones />, permission: 'tickets.read' },
        { to: '/ops/integrity', label: t('ops.nav.integrity'), icon: <ShieldCheck />, permission: 'orders.read' },
        { to: '/ops/claims', label: t('ops.nav.claims'), icon: <FileWarning />, permission: 'orders.read' },
        { to: '/ops/returns', label: t('ops.nav.returns'), icon: <Undo2 />, permission: 'orders.read' }, // v1.2 customer
        { to: '/ops/messaging', label: t('ops.nav.messaging'), icon: <MessageSquareText />, permission: 'audit.read' }, // v1.2 customer
        { to: '/ops/bot', label: t('ops.nav.bot'), icon: <Bot />, permission: 'orders.read' }, // v1.2 customer
        { to: '/ops/partners', label: t('ops.nav.partners'), icon: <Handshake />, permission: 'dispatch.manage' },
      ],
    },
    {
      label: t('ops.nav.group.workforce'),
      items: [
        { to: '/ops/heroes', label: t('ops.nav.heroes'), icon: <Bike />, permission: 'couriers.read' },
        { to: '/ops/shifts', label: t('ops.nav.shifts'), icon: <CalendarClock />, permission: 'shifts.read' },
        { to: '/ops/cash', label: t('ops.nav.cash'), icon: <Wallet />, permission: 'cash.read' },
        { to: '/ops/forecast', label: t('ops.nav.forecast'), icon: <TrendingUp />, permission: 'shifts.read' },
        { to: '/ops/growth/recruitment', label: t('ops.nav.growthRecruitment'), icon: <UserPlus />, permission: 'couriers.read' }, // v1.2 growth
      ],
    },
    {
      label: t('ops.nav.group.finance'),
      items: [
        { to: '/ops/finance', end: true, label: t('ops.nav.finance'), icon: <Banknote />, permission: 'finance.read' },
        { to: '/ops/finance/settlements', label: t('ops.nav.settlements'), icon: <ReceiptText />, permission: 'finance.read' },
        { to: '/ops/finance/payouts', label: t('ops.nav.payouts'), icon: <Users />, permission: 'finance.read' },
        { to: '/ops/finance/advances', label: t('ops.nav.advances'), icon: <HandCoins />, permission: 'finance.read' },
        { to: '/ops/finance/collections', label: t('ops.nav.collections'), icon: <QrCode />, permission: 'finance.read' },
        { to: '/ops/growth/referrals', label: t('ops.nav.growthReferrals'), icon: <Gift />, permission: 'finance.read' }, // v1.2 growth
        { to: '/ops/finance/hero-payouts', label: t('ops.nav.heroPayouts'), icon: <ArrowDownToLine />, permission: 'finance.read' }, // v1.2 money
        { to: '/ops/finance/e-invoices', label: t('ops.nav.eInvoices'), icon: <FileText />, permission: 'finance.read' }, // v1.2 money
        { to: '/ops/finance/gateway', label: t('ops.nav.gateway'), icon: <CreditCard />, permission: 'finance.read' }, // v1.2 money
      ],
    },
    {
      label: t('ops.nav.group.commercial'),
      items: [
        { to: '/ops/brands', label: t('ops.nav.brands'), icon: <Building2 />, permission: 'brands.read' },
        { to: '/ops/growth/applications', label: t('ops.nav.growthApplications'), icon: <Inbox />, permission: 'brands.read' }, // v1.2 growth
        { to: '/ops/pricing', label: t('ops.nav.pricing'), icon: <Tags />, permission: 'pricing.manage' },
        { to: '/ops/surcharges', label: t('ops.nav.surcharges'), icon: <Flame />, permission: 'finance.read' }, // v1.2 money
      ],
    },
    {
      label: t('ops.nav.group.admin'),
      items: [
        { to: '/ops/network', label: t('ops.nav.network'), icon: <Network />, permission: 'network.read' },
        { to: '/ops/time-slots', label: t('ops.nav.timeSlots'), icon: <Clock />, permission: 'network.read' }, // v1.2 money
        { to: '/ops/users', label: t('ops.nav.users'), icon: <Users />, permission: 'users.read' },
        { to: '/ops/integrations', label: t('ops.nav.integrations'), icon: <Plug />, permission: 'integrations.manage' },
        { to: '/ops/settings', label: t('ops.nav.settings'), icon: <Cog />, permission: 'settings.manage' },
        { to: '/ops/audit', label: t('ops.nav.audit'), icon: <FileClock />, permission: 'audit.read' },
        { to: '/ops/system', label: t('ops.nav.system'), icon: <Server />, permission: 'settings.manage' },
      ],
    },
  ];

  return (
    <AppShell nav={nav} title={t('ops.shell.title')} profilePath="/ops/profile" notificationsPath="/ops/notifications" headerExtra={<span className="hidden items-center gap-2 text-sm text-ink-500 md:flex"><Map className="h-4 w-4" />{t('ops.header.network')}</span>}>
      <SosAlertBanner /> {/* hero safety */}
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route index element={<p.Dashboard />} />
          <Route path="live" element={<p.Live />} />
          <Route path="analytics" element={<p.Analytics />} />
          <Route path="orders" element={<p.Orders />} />
          <Route path="orders/new" element={<p.NewOrder />} />
          <Route path="orders/labels" element={<p.Labels />} />
          <Route path="orders/:id" element={<p.OrderDetail />} />
          <Route path="pickups" element={<p.Pickups />} />
          <Route path="dispatch" element={<p.Dispatch />} />
          <Route path="dispatch/runsheets/:id" element={<p.RunsheetDetail />} />
          <Route path="hub" element={<p.HubScan />} />
          <Route path="customers" element={<p.Customers />} />
          <Route path="customers/:id" element={<p.CustomerDetail />} />
          <Route path="tickets" element={<p.Tickets />} />
          <Route path="tickets/:id" element={<p.TicketDetail />} />
          <Route path="network" element={<p.Network />} />
          <Route path="pricing" element={<p.Pricing />} />
          <Route path="heroes" element={<p.Heroes />} />
          <Route path="heroes/:id" element={<p.HeroDetail />} />
          <Route path="shifts" element={<p.Shifts />} />
          <Route path="cash" element={<p.Cash />} />
          <Route path="finance" element={<p.Finance />} />
          <Route path="finance/settlements" element={<p.Settlements />} />
          <Route path="finance/settlements/:id" element={<p.SettlementDetail />} />
          <Route path="finance/payouts" element={<p.Payouts />} />
          <Route path="brands" element={<p.Brands />} />
          <Route path="brands/:id" element={<p.BrandDetail />} />
          {/* v1.2 growth */}
          <Route path="growth/applications" element={<p.GrowthApplications />} />
          <Route path="growth/recruitment" element={<p.GrowthRecruitment />} />
          <Route path="growth/referrals" element={<p.GrowthReferrals />} />
          <Route path="users" element={<p.Users />} />
          <Route path="settings" element={<p.Settings />} />
          <Route path="integrations" element={<p.Integrations />} />
          <Route path="audit" element={<p.Audit />} />
          <Route path="system" element={<p.System />} />
          <Route path="notifications" element={<p.Notifications />} />
          <Route path="profile" element={<p.Profile />} />
          <Route path="integrity" element={<p.Integrity />} />
          <Route path="claims" element={<p.Claims />} />
          <Route path="claims/:id" element={<p.ClaimDetail />} />
          <Route path="finance/advances" element={<p.Advances />} />
          <Route path="finance/collections" element={<p.Collections />} />
          <Route path="finance/hero-payouts" element={<p.HeroPayouts />} />{/* v1.2 money */}
          <Route path="finance/e-invoices" element={<p.EInvoices />} />{/* v1.2 money */}
          <Route path="finance/gateway" element={<p.Gateway />} />{/* v1.2 money */}
          <Route path="surcharges" element={<p.Surcharges />} />{/* v1.2 money */}
          <Route path="time-slots" element={<p.TimeSlots />} />{/* v1.2 money */}
          <Route path="partners" element={<p.Partners />} />
          <Route path="forecast" element={<p.Forecast />} />
          {/* v1.2 customer */}
          <Route path="returns" element={<p.Returns />} />
          <Route path="messaging" element={<p.Messaging />} />
          <Route path="bot" element={<p.Bot />} />
          <Route path="market" element={<p.Market />} /> {/* v1.2 market */}
          <Route path="market/:id" element={<p.MarketStudy />} /> {/* v1.2 market */}
          <Route path="warehouse" element={<p.Warehouse />} />
          <Route path="transfers" element={<p.Transfers />} />
          <Route path="transfers/:id" element={<p.Manifest />} />
          <Route path="incidents" element={<p.Incidents />} /> {/* hero safety */}
          <Route path="incidents/:id" element={<p.IncidentDetail />} /> {/* hero safety */}
          <Route path="*" element={<Navigate to="/ops" replace />} />
        </Routes>
      </Suspense>
    </AppShell>
  );
}
