import { registerDictionary } from '@/i18n';

/** Brand portal shell strings. Page strings live in brand/pages/i18n.ts. */
registerDictionary({
  'brand.nav.dashboard': { en: 'Overview', ar: 'نظرة عامة' },
  'brand.nav.orders': { en: 'Orders', ar: 'الطلبات' },
  'brand.nav.newOrder': { en: 'New order', ar: 'طلب جديد' },
  'brand.nav.bulk': { en: 'Bulk upload', ar: 'رفع طلبات بالجملة' },
  'brand.nav.pickups': { en: 'Pickups', ar: 'مواعيد الاستلام' },
  'brand.nav.orderLinks': { en: 'Order links', ar: 'روابط الطلب' },
  'brand.nav.claims': { en: 'Claims', ar: 'المطالبات' },
  'brand.nav.returns': { en: 'Returns', ar: 'المرتجعات' }, // v1.2 customer
  'brand.nav.insights': { en: 'Insights', ar: 'رؤى الأداء' }, // v1.2 customer
  'brand.nav.group.business': { en: 'Business', ar: 'الأعمال' },
  'brand.nav.wallet': { en: 'Wallet & settlements', ar: 'المحفظة والتسويات' },
  'brand.nav.analytics': { en: 'Analytics', ar: 'التحليلات' },
  'brand.nav.support': { en: 'Support', ar: 'الدعم' },
  'brand.nav.group.account': { en: 'Account', ar: 'الحساب' },
  'brand.nav.team': { en: 'Team', ar: 'الفريق' },
  'brand.nav.integrations': { en: 'Integrations', ar: 'ربط المتاجر' },
  'brand.nav.developers': { en: 'API & webhooks', ar: 'API والويب هوك' },
  'brand.nav.customIntegration': { en: 'Connect any website', ar: 'اربط أي موقع' },
  'brand.nav.settings': { en: 'Settings', ar: 'الإعدادات' },
  'brand.pending.title': { en: 'Your account is under review', ar: 'حسابك قيد المراجعة' },
  'brand.pending.body': {
    en: 'Our team is verifying your details. You can explore the portal; order creation unlocks once your account is activated.',
    ar: 'فريقنا بيراجع بياناتك. تقدر تستكشف البوابة، وإنشاء الطلبات هيتفعّل بعد تفعيل الحساب.',
  },
});
