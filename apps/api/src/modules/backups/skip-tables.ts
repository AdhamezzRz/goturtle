/** Never emptied or loaded by a restore: migration bookkeeping, the backup catalogue itself and job heartbeats. */
export const RESTORE_SKIP_TABLES = ['__drizzle_migrations', 'backups', 'backup_restores', 'job_locks'];
