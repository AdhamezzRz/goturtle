import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Gift } from 'lucide-react';
import { toast } from 'sonner';
import { Input } from '@/components/ui';
import { errorMessage, useI18n } from '@/i18n';
import { useDebounced } from '@/lib/hooks';
import { publicApi, PUB, type GrowthConfig, type ZoneOption } from '../api';

export const useGrowthConfig = () =>
  useQuery({ queryKey: ['growth', 'config'], queryFn: () => publicApi<GrowthConfig>(`${PUB}/config`), staleTime: 300_000 });

export const useServiceableZones = () =>
  useQuery({ queryKey: ['growth', 'zones'], queryFn: () => publicApi<ZoneOption[]>('/network/zones/serviceable'), staleTime: 300_000 });

/** Zones sorted by city then name, as select options. */
export function useZoneOptions() {
  const { pick } = useI18n();
  const zones = useServiceableZones();
  const options = [...(zones.data ?? [])]
    .sort((a, b) => pick(a.city, 'name').localeCompare(pick(b.city, 'name')) || pick(a, 'name').localeCompare(pick(b, 'name')))
    .map((z) => ({ value: z.id, label: `${pick(z, 'name')} — ${pick(z.city, 'name')}` }));
  return { ...zones, options };
}

/** Sends the SMS code for a public flow and remembers whether one was sent. */
export function useOtp(flow: 'brand-signup' | 'hero-signup' | 'hero-login') {
  const { locale, t } = useI18n();
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [devCode, setDevCode] = useState<string | null>(null);
  const [error, setError] = useState<string | undefined>();
  const send = useMutation({
    mutationFn: (phone: string) => publicApi<{ expiresInMinutes: number; devCode?: string }>(`${PUB}/otp`, { method: 'POST', body: { phone, flow, locale } }),
    onSuccess: (r, phone) => {
      setSentTo(phone);
      setDevCode(r.devCode ?? null);
      setError(undefined);
      toast.success(t('growth.otp.sent', { min: r.expiresInMinutes }));
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return { send: (phone: string) => send.mutate(phone), sending: send.isPending, sentTo, devCode, error, setError, reset: () => { setSentTo(null); setDevCode(null); } };
}

/** Optional invite code with a live "Invited by …" check. */
export function ReferralInput({ value, onChange, enabled }: { value: string; onChange: (v: string) => void; enabled: boolean }) {
  const { t } = useI18n();
  const code = useDebounced(value.trim().toUpperCase(), 400);
  const lookup = useQuery({
    queryKey: ['growth', 'referral', code],
    queryFn: () => publicApi<{ valid: boolean; inviterName?: string; inviterType?: string }>(`${PUB}/referral/${encodeURIComponent(code)}`),
    enabled: enabled && /^[A-Z0-9]{4,16}$/.test(code),
    staleTime: 300_000,
  });
  if (!enabled) return null;
  return (
    <div>
      <label htmlFor="gt-ref" className="mb-1.5 block text-sm font-medium text-ink-700 dark:text-ink-200">{t('growth.f.referral')}</label>
      <Input id="gt-ref" className="ltr uppercase" maxLength={16} value={value} onChange={(e) => onChange(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} leading={<Gift className="h-4 w-4" />} placeholder="GTXXXXXX" />
      {code && lookup.data?.valid && <p className="mt-1 text-xs font-semibold text-turtle-700 dark:text-turtle-300">{t('growth.ref.invitedBy', { name: lookup.data.inviterName ?? '' })}</p>}
      {code && lookup.data && !lookup.data.valid && <p className="mt-1 text-xs font-medium text-red-600">{t('error.INVALID_REFERRAL_CODE')}</p>}
      {!code && <p className="mt-1 text-xs text-ink-500">{t('growth.ref.hint')}</p>}
    </div>
  );
}
