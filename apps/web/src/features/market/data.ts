import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { API_BASE, ApiError, api, sessionStore, type Paginated } from '@/lib/api';
import { errorMessage, useI18n } from '@/i18n';
import type { LaunchTask, Study, StudyListRow, TaskPhase, TaskStatus } from './types';

export const marketKeys = {
  list: (q: string, page: number) => ['market', 'studies', q, page] as const,
  study: (id: string) => ['market', 'study', id] as const,
};

export function useStudies(q: string, page: number) {
  return useQuery({
    queryKey: marketKeys.list(q, page),
    queryFn: () => api<Paginated<StudyListRow>>('/market/studies', { query: { q, page, pageSize: 20 } }),
    placeholderData: keepPreviousData,
  });
}

export function useStudy(id: string) {
  return useQuery({ queryKey: marketKeys.study(id), queryFn: () => api<Study>(`/market/studies/${id}`), staleTime: 60_000 });
}

/**
 * Multipart upload with progress (fetch has no upload progress). Retries once
 * after a token refresh when the access token has expired.
 */
export function uploadStudy(form: FormData, onProgress: (ratio: number) => void, signal?: AbortSignal): Promise<Study> {
  const send = () =>
    new Promise<Study>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_BASE}/market/studies`);
      const token = sessionStore.user()?.accessToken;
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      };
      xhr.onload = () => {
        let body: { code?: string; message?: string | string[]; details?: unknown } & Partial<Study> = {};
        try {
          body = JSON.parse(xhr.responseText || '{}');
        } catch {
          /* non-JSON */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as Study);
        else {
          const message = Array.isArray(body.message) ? body.message.join(' · ') : body.message ?? xhr.statusText;
          reject(new ApiError(xhr.status, body.code ?? String(xhr.status), message, body.details));
        }
      };
      xhr.onerror = () => reject(new ApiError(0, 'NETWORK', 'Network error — check your connection'));
      xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', () => xhr.abort());
      xhr.send(form);
    });
  return send().catch(async (err) => {
    if (err instanceof ApiError && err.status === 401) {
      // api() refreshes the session on 401; then try the upload once more.
      await api('/market/studies', { query: { pageSize: 1 } }).catch(() => undefined);
      return send();
    }
    throw err;
  });
}

export function useStudyMutations(id: string) {
  const qc = useQueryClient();
  const { t } = useI18n();
  const key = marketKeys.study(id);
  const patchTaskLocal = (taskId: string, patch: Partial<LaunchTask>) =>
    qc.setQueryData<Study>(key, (s) => (s ? { ...s, tasks: s.tasks.map((x) => (x.id === taskId ? { ...x, ...patch } : x)) } : s));

  const updateTask = useMutation({
    mutationFn: ({ taskId, body }: { taskId: string; body: { status?: TaskStatus; ownerRole?: string | null; dueDate?: string | null } }) =>
      api<LaunchTask>(`/market/studies/${id}/tasks/${taskId}`, { method: 'PATCH', body }),
    onMutate: async ({ taskId, body }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Study>(key);
      patchTaskLocal(taskId, body as Partial<LaunchTask>);
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast.error(errorMessage(e));
    },
    onSuccess: (task) => {
      patchTaskLocal(task.id, task);
      qc.invalidateQueries({ queryKey: ['market', 'studies'] });
    },
  });

  const addTask = useMutation({
    mutationFn: (body: { phase: TaskPhase; title: string; detail?: string; ownerRole?: string; dueDate?: string }) =>
      api<LaunchTask>(`/market/studies/${id}/tasks`, { method: 'POST', body }),
    onSuccess: (task) => {
      qc.setQueryData<Study>(key, (s) => (s ? { ...s, tasks: [...s.tasks, task] } : s));
      qc.invalidateQueries({ queryKey: ['market', 'studies'] });
      toast.success(t('market.board.added'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rename = useMutation({
    mutationFn: (name: string) => api<{ id: string; name: string }>(`/market/studies/${id}`, { method: 'PATCH', body: { name } }),
    onSuccess: (r) => {
      qc.setQueryData<Study>(key, (s) => (s ? { ...s, name: r.name } : s));
      qc.invalidateQueries({ queryKey: ['market', 'studies'] });
      toast.success(t('market.study.renamed'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: () => api(`/market/studies/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ['market', 'studies'] });
      toast.success(t('market.study.deleted'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return { updateTask, addTask, rename, remove };
}
