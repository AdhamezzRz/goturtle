import { api } from '@/lib/api';
import { useI18n } from '@/i18n';
import { PageTop } from '@/portals/hero/components/kit';
import { TrainingPanel, type Fetcher } from '../training/TrainingPanel';
import '../i18n';

const fetcher: Fetcher = (path, opts) => api(path, opts);

/** /hero/training: the same lessons and quiz the applicants take. */
export default function HeroTrainingPage() {
  const { t } = useI18n();
  return (
    <div>
      <PageTop to="/hero/me" title={t('growth.train.title')} subtitle={t('growth.hero.trainingSub')} />
      <TrainingPanel base="/hero/training" fetcher={fetcher} queryKey={['hero', 'growth', 'training']} />
    </div>
  );
}
