import type { ReactNode } from 'react';
import { Activity, Bug, DatabaseBackup, KeyRound, LogIn, SlidersHorizontal } from 'lucide-react';
import { useQueryState } from '@/lib/hooks';
import { useI18n } from '@/i18n';

import type { SecuritySettings as Policy, SettingRow } from '../api';
import { BackupsPanel } from './BackupsPanel';
import { ErrorsPanel } from './ErrorsPanel';
import { KeysPanel } from './KeysPanel';
import { PolicyForm } from './PolicyForm';
import { SignInsPanel } from './SignInsPanel';
import { StatusPanel } from './StatusPanel';
import '../i18n';

const SECTIONS = ['policy', 'signins', 'backups', 'errors', 'status', 'keys'] as const;
type Section = (typeof SECTIONS)[number];
const ICONS: Record<Section, ReactNode> = {
  policy: <SlidersHorizontal className="h-4 w-4" />,
  signins: <LogIn className="h-4 w-4" />,
  backups: <DatabaseBackup className="h-4 w-4" />,
  errors: <Bug className="h-4 w-4" />,
  status: <Activity className="h-4 w-4" />,
  keys: <KeyRound className="h-4 w-4" />,
};

/** Ops → Settings → Security: policy, sign-ins, backups, errors, status page and API key rotation. */
export function SecuritySettings({ row }: { row: SettingRow<Policy> | undefined }) {
  const { t } = useI18n();
  const [s, setS] = useQueryState({ sec: 'policy' });
  const section = (SECTIONS as readonly string[]).includes(s.sec) ? (s.sec as Section) : 'policy';
  return (
    <div>
      <div className="mb-5 flex gap-1 overflow-x-auto rounded-xl bg-ink-100/70 p-1 dark:bg-ink-800/60" role="tablist">
        {SECTIONS.map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={section === k}
            onClick={() => setS({ sec: k })}
            className={section === k
              ? 'flex shrink-0 items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-sm font-semibold text-turtle-700 shadow-sm dark:bg-ink-900 dark:text-lime-300'
              : 'flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium text-ink-600 hover:text-ink-900 dark:text-ink-300 dark:hover:text-white'}
          >
            {ICONS[k]}{t(`sec.tab.${k}`)}
          </button>
        ))}
      </div>
      {section === 'policy' && row && <PolicyForm row={row} />}
      {section === 'signins' && <SignInsPanel />}
      {section === 'backups' && <BackupsPanel />}
      {section === 'errors' && <ErrorsPanel />}
      {section === 'status' && <StatusPanel />}
      {section === 'keys' && <KeysPanel />}
    </div>
  );
}

