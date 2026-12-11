import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, ChevronRight, MonitorSmartphone, Plug } from 'lucide-react';
import { cn } from '@/lib/cn';
import { useI18n } from '@/i18n';
import './i18n';

/** Entry points to the WordPress plugin, the website widgets and the API guide. */
export function IntegrationLinks({ className }: { className?: string }) {
  const { t } = useI18n();
  const items: Array<{ to: string; icon: ReactNode; title: string; hint: string }> = [
    { to: '/brand/integrations/wordpress', icon: <Plug className="h-5 w-5" />, title: t('brand.int.links.wordpress'), hint: t('brand.int.links.wordpressHint') },
    { to: '/brand/integrations/widgets', icon: <MonitorSmartphone className="h-5 w-5" />, title: t('brand.int.links.widgets'), hint: t('brand.int.links.widgetsHint') },
    { to: '/brand/integrations/api-guide', icon: <BookOpen className="h-5 w-5" />, title: t('brand.int.links.guide'), hint: t('brand.int.links.guideHint') },
  ];
  return (
    <nav aria-label={t('brand.int.links.title')} className={cn('grid grid-cols-1 gap-3 md:grid-cols-3', className)}>
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          className="group flex items-start gap-3 rounded-2xl border border-ink-200 bg-white p-4 transition hover:border-turtle-400 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:border-ink-800 dark:bg-ink-900 dark:hover:border-turtle-600"
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-turtle-50 text-turtle-700 dark:bg-turtle-950 dark:text-turtle-300">{item.icon}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-ink-900 dark:text-white">{item.title}</span>
            <span className="mt-0.5 block text-sm text-ink-500">{item.hint}</span>
          </span>
          <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-ink-400 transition group-hover:text-turtle-600 rtl:rotate-180" />
        </Link>
      ))}
    </nav>
  );
}
