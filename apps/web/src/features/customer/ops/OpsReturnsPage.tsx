import { useI18n } from '@/i18n';
import { PageHeader } from '@/components/ui';
import { RequirePermission, useBrandOptions } from '@/portals/ops/components/opsb';
import { ReturnsBoard } from '../returns/ReturnsBoard';
import '../i18n';

/** Ops → Return requests: every brand's return / exchange requests; decide on a brand's behalf. */
export default function OpsReturnsPage() {
  const { t } = useI18n();
  const brands = useBrandOptions();
  return (
    <RequirePermission permission="orders.read">
      <PageHeader title={t('cx.returns.title')} subtitle={t('cx.returns.opsSubtitle')} />
      <ReturnsBoard mode="ops" brands={brands.data} />
    </RequirePermission>
  );
}
