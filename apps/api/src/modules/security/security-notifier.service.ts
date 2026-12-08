import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import type { UserRole } from '@goturtle/shared';
import type { Db } from '../../db/client';
import { notifications, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';

export interface SecurityMessage {
  /** Stored in notifications.template (portals use it to pick an icon / link). */
  template: string;
  en: { title: string; body: string };
  ar: { title: string; body: string };
  data?: Record<string, unknown> | null;
  /** Also e-mail users that have an address (delivered by the notifications.send job). */
  email?: boolean;
}

/**
 * Security and reliability alerts through the existing notification pipeline:
 * an in-app (bell) row per user, plus a queued e-mail row that the
 * `notifications.send` job delivers through the configured provider.
 * Never throws — an alert must not break the action that caused it.
 */
@Injectable()
export class SecurityNotifier {
  private readonly log = new Logger(SecurityNotifier.name);
  constructor(@InjectDb() private readonly db: Db) {}

  async toUsers(userIds: string[], msg: SecurityMessage): Promise<number> {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (!ids.length) return 0;
    try {
      const recipients = await this.db
        .select({ id: users.id, locale: users.locale, email: users.email })
        .from(users)
        .where(and(inArray(users.id, ids), eq(users.status, 'ACTIVE')));
      const now = new Date();
      const rows: Array<typeof notifications.$inferInsert> = [];
      for (const u of recipients) {
        const text = u.locale === 'en' ? msg.en : msg.ar;
        const base = { userId: u.id, template: msg.template.slice(0, 60), locale: u.locale, title: text.title.slice(0, 200), body: text.body, data: msg.data ?? null };
        rows.push({ ...base, channel: 'IN_APP', recipient: u.id, status: 'SENT', sentAt: now, provider: 'in_app' });
        if (msg.email && u.email) rows.push({ ...base, channel: 'EMAIL', recipient: u.email, status: 'QUEUED' });
      }
      if (rows.length) await this.db.insert(notifications).values(rows);
      return recipients.length;
    } catch (err) {
      this.log.error(`security alert ${msg.template} failed: ${err instanceof Error ? err.message : err}`);
      return 0;
    }
  }

  async toRoles(roles: UserRole[], msg: SecurityMessage): Promise<number> {
    try {
      const rows = await this.db
        .select({ id: users.id })
        .from(users)
        .where(and(inArray(users.role, roles), eq(users.status, 'ACTIVE')))
        .limit(200);
      return await this.toUsers(rows.map((r) => r.id), msg);
    } catch (err) {
      this.log.error(`security alert ${msg.template} failed: ${err instanceof Error ? err.message : err}`);
      return 0;
    }
  }
}
