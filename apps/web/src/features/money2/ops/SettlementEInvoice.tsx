import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus2, ReceiptText } from 'lucide-react';
import { toast } from 'sonner';
import { api, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateOnly } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Button, Card, CardHeader } from '@/components/ui';
import { Amount, Ltr, M2State } from '../ui';
import type { EInvoiceDetail, EInvoiceRow, EtaReadiness } from '../types';
import { EInvoiceDrawer } from './EInvoicesPage';
import '../i18n';

/** Settlement detail → the ETA e-invoice (and credit notes) of this settlement, with an "Issue" button. */
export function SettlementEInvoice({ settlementId, status }: { settlementId: string; status: string }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState('');
  const ready = useQuery({ queryKey: ['m2', 'eta', 'readiness'], queryFn: () => api<EtaReadiness>('/e-invoices/readiness') });
  const docs = useQuery({ queryKey: ['m2', 'eta', 'settlement', settlementId], queryFn: () => api<Paginated<EInvoiceRow>>('/e-invoices', { query: { settlementId, pageSize: 20 } }) });
  const issue = useMutation({
    mutationFn: () => api<EInvoiceDetail>(`/e-invoices/settlements/${settlementId}`, { method: 'POST' }),
    onSuccess: (d) => { toast.success(t('m2.eta.issued.ok', { code: d.internalId })); void qc.invalidateQueries({ queryKey: ['m2', 'eta'] }); setOpen(d.id); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!ready.data?.enabled && !docs.data?.data.length) return null;
  const final = status === 'APPROVED' || status === 'PAID';
  const hasInvoice = docs.data?.data.some((d) => d.documentType === 'I' && d.status !== 'CANCELLED');
  return (
    <Card className="mb-5">
      <CardHeader
        title={<span className="inline-flex items-center gap-2"><ReceiptText className="h-5 w-5 text-turtle-600" />{t('m2.eta.forSettlement')}</span>}
        subtitle={!final ? t('m2.eta.notFinal') : undefined}
        actions={can('finance.manage') && final && !hasInvoice && ready.data?.enabled ? <Button size="sm" icon={<FilePlus2 className="h-4 w-4" />} loading={issue.isPending} onClick={() => issue.mutate()}>{t('m2.eta.issue')}</Button> : null}
      />
      {!!docs.data?.data.length && (
        <ul className="mt-3 divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
          {docs.data.data.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => setOpen(d.id)} className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-start text-sm hover:bg-ink-50 dark:hover:bg-ink-800/50">
                <span className="min-w-0"><Ltr className="font-mono text-xs font-semibold">{d.internalId}</Ltr> <span className="text-xs text-ink-500">{t(`m2.eta.type.${d.documentType}`)} · {dateOnly(d.issuedAt)}</span></span>
                <span className="flex items-center gap-2"><Amount cents={d.totalCents} className="font-semibold" /><M2State value={d.status} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <EInvoiceDrawer id={open} onClose={() => setOpen('')} onOpen={setOpen} />
    </Card>
  );
}
