import type { Me } from '@/lib/auth';

/** v1.2 security — response shapes of /security, /backups, /status and /api-keys rotation. */

export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesLeft: number;
  required: boolean;
}

export interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  issuer: string;
  account: string;
  digits: number;
  periodSeconds: number;
}

export interface LoginChallenge {
  twoFactorRequired: true;
  setupRequired: boolean;
  challengeToken: string;
  expiresInSeconds: number;
}

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  user: Me;
}

export interface DeviceSession {
  id: string;
  device: string | null;
  browser: string | null;
  os: string | null;
  ip: string | null;
  lastIp: string | null;
  twoFactor: boolean;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  current?: boolean;
}

export interface AdminSession extends DeviceSession {
  user: { id: string; name: string; role: string; phone: string };
}

export interface PersonRef {
  id: string;
  name: string;
  role: string;
  phone: string;
}

export interface LockRow {
  id: string;
  scope: 'ACCOUNT' | 'IP';
  label: string;
  user: PersonRef | null;
  failures: number;
  level: number;
  locked: boolean;
  lockedUntil: string | null;
  lastFailureAt: string | null;
}

export interface FailedAttempt {
  id: string;
  identifier: string;
  user: PersonRef | null;
  ip: string | null;
  reason: string | null;
  createdAt: string;
}

export interface UserSecurity {
  user: PersonRef;
  twoFactor: TwoFactorStatus;
  lock: { id: string; failures: number; locked: boolean; lockedUntil: string | null } | null;
  sessions: DeviceSession[];
}

export interface SecuritySettings {
  twoFactorRequiredForStaff: boolean;
  lockoutThreshold: number;
  lockoutWindowMinutes: number;
  lockoutMinutes: number;
  ipLockoutThreshold: number;
  newDeviceAlerts: boolean;
  apiKeyRotationDays: number;
  apiKeyOverlapHours: number;
  backupEnabled: boolean;
  backupHour: number;
  backupRetentionDays: number;
  errorAlertThreshold: number;
  errorAlertWindowMinutes: number;
  statusGapsAsDowntime: boolean;
}

export interface SettingRow<T> {
  key: string;
  description: string;
  value: T;
  defaults: T;
  isDefault: boolean;
  updatedAt: string | null;
  updatedBy: { id: string; name: string } | null;
}

export interface Backup {
  id: string;
  fileName: string;
  kind: 'SCHEDULED' | 'MANUAL' | 'PRE_RESTORE' | 'FOUND';
  status: 'RUNNING' | 'COMPLETED' | 'FAILED';
  day: string | null;
  sizeBytes: number;
  checksum: string | null;
  tablesDone: number;
  tablesTotal: number;
  rowsTotal: number;
  slices: number;
  appVersion: string | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
  durationSeconds: number | null;
  createdByName: string | null;
  restorable: boolean;
  confirmationPhrase: string;
}

export interface BackupRestore {
  id: string;
  backupId: string;
  fileName: string;
  status: 'PREPARING' | 'RESTORING' | 'COMPLETED' | 'FAILED';
  safetyBackupId: string | null;
  tablesRestored: number;
  rowsRestored: number;
  error: string | null;
  requestedByName: string | null;
  startedAt: string;
  completedAt: string | null;
}

export interface BackupList {
  data: Backup[];
  summary: {
    enabled: boolean;
    hour: number;
    retentionDays: number;
    lastSuccessAt: string | null;
    lastSuccessAgeHours: number | null;
    totalBytes: number;
    running: boolean;
    restore: BackupRestore | null;
  };
}

export type ErrorStatus = 'OPEN' | 'RESOLVED' | 'IGNORED';

export interface ErrorEvent {
  id: string;
  kind: 'HTTP' | 'JOB';
  name: string;
  message: string;
  method: string | null;
  path: string | null;
  statusCode: number | null;
  jobName: string | null;
  count: number;
  status: ErrorStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt: string | null;
}

export interface ErrorEventDetail extends ErrorEvent {
  stack: string | null;
  context: Record<string, unknown> | null;
  windowCount: number;
  lastAlertAt: string | null;
  resolutionNote: string | null;
}

export type ComponentId = 'api' | 'database' | 'jobs' | 'notifications';
export type ComponentState = 'ok' | 'degraded' | 'down';
export type IncidentImpact = 'MINOR' | 'MAJOR' | 'CRITICAL' | 'MAINTENANCE';
export type IncidentStatus = 'INVESTIGATING' | 'IDENTIFIED' | 'MONITORING' | 'RESOLVED';

export interface DayBar {
  day: string;
  state: ComponentState | 'none';
  uptime: number | null;
}

export interface IncidentUpdate {
  at: string;
  status: IncidentStatus;
  message: string;
  messageAr: string;
  byName?: string | null;
}

export interface Incident {
  id: string;
  title: string;
  titleAr: string;
  impact: IncidentImpact;
  status: IncidentStatus;
  components: ComponentId[];
  startedAt: string;
  resolvedAt: string | null;
  updates: IncidentUpdate[];
}

export interface PublicStatus {
  overall: ComponentState;
  maintenance: boolean;
  checkedAt: string;
  components: Array<{ id: ComponentId; state: ComponentState; detail: Record<string, number | string | null>; uptime: number | null; days: DayBar[] }>;
  incidents: Incident[];
}

export interface StatusDetails {
  checks: Array<{ component: ComponentId; state: ComponentState; detail: Record<string, number | string | null>; internal?: Record<string, unknown> }>;
  history: Record<ComponentId, { uptime: number | null; days: Array<DayBar & { ok: number; degraded: number; down: number; missing: number }> }>;
  sampleEverySeconds: number;
}

export interface RotationDueKey {
  id: string;
  name: string;
  prefix: string;
  brandId: string;
  brandName?: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  ageDays: number;
}

/** Human size: 1.2 MB. */
export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
