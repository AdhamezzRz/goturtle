import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ReceiptText } from 'lucide-react';
import { toast } from 'sonner';
import type { EtaReceiverType } from '@goturtle/shared';
import { api, download, type Paginated } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateOnly } from '@/lib/format';
import { errorMessage, useI18n } from '@/i18n';
import { Badge, Button, Card, CardHeader, Field, Input, Select } from '@/components/ui';
import { Amount, Ltr, M2State } from '../ui';
import type { EInvoiceRow, TaxProfile } from '../types';
import '../i18n';

const FIELDS = ['legalName', 'taxRegistrationNumber', 'nationalId', 'governate', 'regionCity', 'street', 'buildingNumber', 'postalCode', 'email'] as const;
type Key = (typeof FIELDS)[number];

/**
 * Tax identity used as the receiver of our e-invoices, plus the brand's e-invoices.
 * Staff pass `brandId` (PUT /e-invoices/tax-profiles/:id); brands use their own profile.
 */
export function BrandTaxProfile({ brandId, canEdit: canEditProp }: { brandId?: string; canEdit?: boolean }) {
  const { t } = useI18n();
  const { me } = useAuth();
  const canEdit = canEditProp ?? (brandId ? true : me?.role === 'BRAND_OWNER');
  const qc = useQueryClient();
  const path = brandId ? `/e-invoices/tax-profiles/${brandId}` : '/brand/e-invoices/tax-profile';
  const q = useQuery({ queryKey: ['m2', 'tax-profile', path], queryFn: () => api<TaxProfile>(path) });
  const docs = useQuery({ queryKey: ['m2', 'brand-eta'], queryFn: () => api<Paginated<EInvoiceRow>>('/brand/e-invoices', { query: { pageSize: 10 } }), enabled: !brandId });
  const [v, setV] = useState<Record<Key, string> & { receiverType: EtaReceiverType }>({ receiverType: 'B', legalName: '', taxRegistrationNumber: '', nationalId: '', governate: '', regionCity: '', street: '', buildingNumber: '', postalCode: '', email: '' });
  useEffect(() => {
    if (!q.data) return;
    setV({ receiverType: q.data.receiverType, ...Object.fromEntries(FIELDS.map((k) => [k, q.data![k] ?? ''])) } as typeof v);
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => api<TaxProfile>(path, { method: 'PUT', body: { receiverType: v.receiverType, ...Object.fromEntries(FIELDS.map((k) => [k, v[k].trim() || null])) } }),
    onSuccess: () => { toast.success(t('m2.saved')); void qc.invalidateQueries({ queryKey: ['m2', 'tax-profile'] }); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!q.data) return null;
  const shown = FIELDS.filter((k) => (v.receiverType === 'P' ? k !== 'taxRegistrationNumber' : k !== 'nationalId'));
  return (
    <Card className="mt-5">
      <CardHeader
        title={<span className="inline-flex items-center gap-2"><ReceiptText className="h-5 w-5 text-turtle-600" />{t('m2.eta.taxProfile')}</span>}
        subtitle={t('m2.eta.taxProfileHint')}
        actions={q.data.missing.length ? <Badge tone="warning">{t('m2.eta.profileMissing', { list: q.data.missing.map((m) => t(`m2.eta.f.${m}`)).join('، ') })}</Badge> : <Badge tone="success">{t('m2.eta.profileComplete')}</Badge>}
      />
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label={t('m2.eta.receiverType')}>{(id) => <Select id={id} disabled={!canEdit} value={v.receiverType} onChange={(e) => setV((s) => ({ ...s, receiverType: e.target.value as EtaReceiverType }))} options={(['B', 'P', 'F'] as const).map((r) => ({ value: r, label: t(`m2.eta.receiver.${r}`) }))} />}</Field>
        {shown.map((k) => (
          <Field key={k} label={t(`m2.eta.f.${k}`)}>
            {(id) => <Input id={id} disabled={!canEdit} dir={['taxRegistrationNumber', 'nationalId', 'postalCode', 'email', 'buildingNumber'].includes(k) ? 'ltr' : undefined} inputMode={k === 'taxRegistrationNumber' || k === 'nationalId' ? 'numeric' : undefined} value={v[k]} onChange={(e) => setV((s) => ({ ...s, [k]: e.target.value }))} maxLength={k === 'legalName' || k === 'street' ? 200 : 100} />}
          </Field>
        ))}
      </div>
      {canEdit && <div className="mt-4 flex justify-end"><Button loading={save.isPending} onClick={() => save.mutate()}>{t('m2.save')}</Button></div>}
      {!brandId && !!docs.data?.data.length && (
        <div className="mt-6">
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-ink-500">{t('m2.eta.brandList')}</p>
          <ul className="divide-y divide-ink-100 rounded-xl border border-ink-100 dark:divide-ink-800 dark:border-ink-800">
            {docs.data.data.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                <span className="min-w-0"><Ltr className="font-mono text-xs font-semibold">{d.internalId}</Ltr> <span className="text-xs text-ink-500">{t(`m2.eta.type.${d.documentType}`)} · {dateOnly(d.issuedAt)}</span></span>
                <span className="flex items-center gap-2">
                  <Amount cents={d.totalCents} className="font-semibold" />
                  <M2State value={d.status} />
                  <Button size="sm" variant="ghost" icon={<Download className="h-4 w-4" />} aria-label={t('m2.eta.json')} onClick={() => void download(`/brand/e-invoices/${d.id}/download`, `${d.internalId}.json`)} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
