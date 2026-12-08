import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { IncidentsLive } from './types';

/** Shared poll of active incidents (shell banner, nav badge, page tab counts): one request every 10 s. */
export function useIncidentsLive(enabled = true) {
  return useQuery({
    queryKey: ['incidents', 'live'],
    queryFn: () => api<IncidentsLive>('/incidents/live'),
    enabled,
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    staleTime: 5_000,
  });
}

/** Sidebar badge: active incidents, red while an SOS is open. */
export function IncidentsNavBadge() {
  const { can } = useAuth();
  const live = useIncidentsLive(can('couriers.track'));
  const n = (live.data?.open ?? 0) + (live.data?.acknowledged ?? 0);
  if (!n) return null;
  const sos = (live.data?.sos.length ?? 0) > 0;
  return (
    <span className={`ltr min-w-[1.5rem] rounded-full px-1.5 py-0.5 text-center text-[11px] font-bold ${sos ? 'animate-pulse bg-red-500 text-white' : 'bg-ink-950/75 text-white'}`}>
      {n}
    </span>
  );
}
