import { useQuery } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { api } from '@/lib/api';
import { ago, dateOnly, num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { Badge, Card, CardHeader, DataTable, EmptyState, type Column } from '@/components/ui';
import type { RotationDueKey } from '../api';
import '../i18n';

/** Ops → Settings → Security → API keys: keys older than the rotation policy, across all brands. */
export function KeysPanel() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['security', 'rotation-due'], queryFn: () => api<{ rotationDays: number; keys: RotationDueKey[] }>('/api-keys/rotation-due') });
  const cols: Column<RotationDueKey>[] = [
    { key: 'brand', header: t('sec.keys.brand'), cell: (k) => <span className="font-medium text-ink-900 dark:text-white">{k.brandName ?? '—'}</span> },
    { key: 'name', header: t('sec.keys.key'), cell: (k) => <div><p>{k.name}</p><p dir="ltr" className="text-start font-mono text-xs text-ink-500">{k.prefix}…</p></div> },
    { key: 'age', header: t('sec.keys.age'), cell: (k) => <Badge tone={k.ageDays >= (q.data?.rotationDays ?? 90) * 2 ? 'danger' : 'warning'}>{t('sec.keys.days', { n: num(k.ageDays) })}</Badge> },
    { key: 'created', header: t('sec.keys.created'), cell: (k) => dateOnly(k.createdAt), hideBelow: 'md' },
    { key: 'used', header: t('sec.keys.lastUsed'), cell: (k) => (k.lastUsedAt ? ago(k.lastUsedAt) : t('sec.keys.never')), hideBelow: 'sm' },
  ];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={t('sec.keys.title')} subtitle={t('sec.keys.hint', { n: num(q.data?.rotationDays ?? 90) })} />
        <p className="text-sm text-ink-500">{t('sec.keys.how')}</p>
      </Card>
      <DataTable
        columns={cols}
        rows={q.data?.keys}
        rowKey={(k) => k.id}
        loading={q.isLoading}
        error={q.error}
        onRetry={() => q.refetch()}
        empty={<EmptyState icon={<KeyRound />} title={t('sec.keys.none')} />}
      />
    </div>
  );
}
