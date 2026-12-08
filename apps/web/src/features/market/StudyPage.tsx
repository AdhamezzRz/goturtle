import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { Button, ConfirmDialog, ErrorState, Field, Input, Menu, Modal, PageHeader, PageLoader, Skeleton } from '@/components/ui';
import { RequirePermission } from '@/portals/ops/components/opsb';
import { useAuth } from '@/lib/auth';
import { num } from '@/lib/format';
import { useI18n } from '@/i18n';
import { useStudy, useStudyMutations } from './data';
import { OrderFlow } from './OrderFlow';
import { LaunchBoard } from './LaunchBoard';
import { AllAreas, Demand, Method, NextRegions, Plan, RegionAreas, Rescue, Scorecard, Setup, Verdict, Why } from './sections';
import { Section, dayName } from './shared';
import './i18n';

// Leaflet is heavy: load the map on its own.
const MarketMap = lazy(() => import('./MarketMap').then((m) => ({ default: m.MarketMap })));

export default function StudyPage() {
  return (
    <RequirePermission permission="analytics.read">
      <Study />
    </RequirePermission>
  );
}

const NAV = ['verdict', 'map', 'rescue', 'flow', 'why', 'demand', 'score', 'plan', 'board', 'areas'] as const;

function Study() {
  const { id = '' } = useParams();
  const { t, dir } = useI18n();
  const { me } = useAuth();
  const navigate = useNavigate();
  const q = useStudy(id);
  const { rename, remove } = useStudyMutations(id);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [newName, setNewName] = useState('');

  if (q.isLoading) return <PageLoader />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const study = q.data;
  const s = study.summary;
  const canDelete = !!me && (me.role === 'SUPER_ADMIN' || me.id === study.createdById);
  const Back = dir === 'rtl' ? ChevronRight : ChevronLeft;

  return (
    <div className="min-w-0">
      <PageHeader
        breadcrumb={
          <Link to="/ops/market" className="inline-flex items-center gap-1 hover:text-ink-800 dark:hover:text-ink-200">
            <Back className="h-4 w-4" />
            {t('market.study.back')}
          </Link>
        }
        title={<span data-testid="study-name">{study.name}</span>}
        subtitle={
          <span>
            {t('market.study.source', {
              file: study.sourceFileName,
              n: num(study.orderCount),
              from: dayName(study.periodStart),
              to: dayName(study.periodEnd, { day: 'numeric', month: 'short', year: 'numeric' }),
            })}
          </span>
        }
        actions={
          <Menu
            trigger={<Button variant="outline" size="sm" icon={<MoreHorizontal className="h-4 w-4" />} aria-label={t('market.action.more')} />}
            items={[
              { label: t('market.study.rename'), icon: <Pencil className="h-4 w-4" />, onClick: () => { setNewName(study.name); setRenaming(true); } },
              { label: t('market.study.delete'), icon: <Trash2 className="h-4 w-4" />, danger: true, hidden: !canDelete, onClick: () => setDeleting(true) },
            ]}
          />
        }
      />

      <nav aria-label={t('market.title')} className="sticky top-16 z-20 -mx-4 mb-6 border-b border-ink-100 bg-white/90 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-xl sm:border dark:border-ink-800 dark:bg-ink-950/90">
        <ul className="flex gap-1 overflow-x-auto scrollbar-none">
          {NAV.map((k) => (
            <li key={k} className="shrink-0">
              <a href={`#${k}`} className="block rounded-lg px-2.5 py-1 text-sm font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-turtle-500 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-white">
                {t(`market.study.nav.${k}`)}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <div className="space-y-12">
        <Verdict s={s} />
        <Section id="map" title={t('market.map.title')} lede={t('market.map.subtitle')}>
          <Suspense fallback={<Skeleton className="h-[380px] w-full sm:h-[520px]" />}>
            <MarketMap s={s} />
          </Suspense>
        </Section>
        <Rescue s={s} />
        <Section id="flow" title={t('market.flow.title')} lede={t('market.flow.subtitle')}>
          <OrderFlow s={s} />
        </Section>
        <Why s={s} />
        <Demand s={s} />
        <Scorecard s={s} />
        <RegionAreas s={s} />
        <Plan s={s} tasks={study.tasks} />
        <Section id="board" title={t('market.board.title')} lede={t('market.board.subtitle')}>
          <LaunchBoard studyId={study.id} s={s} tasks={study.tasks} canEdit />
        </Section>
        <Setup s={s} />
        <NextRegions s={s} />
        <AllAreas s={s} />
        <Method s={s} />
      </div>

      <Modal
        open={renaming}
        onClose={() => setRenaming(false)}
        title={t('market.study.rename')}
        footer={
          <>
            <Button variant="outline" onClick={() => setRenaming(false)}>{t('action.cancel')}</Button>
            <Button loading={rename.isPending} disabled={newName.trim().length < 2} onClick={() => rename.mutate(newName.trim(), { onSuccess: () => setRenaming(false) })}>{t('action.save')}</Button>
          </>
        }
      >
        <Field label={t('market.upload.name')}>
          {(id) => <Input id={id} value={newName} maxLength={160} onChange={(e) => setNewName(e.target.value)} autoFocus />}
        </Field>
      </Modal>
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        danger
        title={t('market.study.delete')}
        description={t('market.study.deleteConfirm')}
        confirmLabel={t('market.study.delete')}
        loading={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/ops/market') })}
      />
    </div>
  );
}
