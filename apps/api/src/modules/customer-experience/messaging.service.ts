import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, count, desc, eq, gte, inArray, isNull, like, lt, lte, sql } from 'drizzle-orm';
import { normalizeEgyptPhone } from '@goturtle/shared';
import type { Db } from '../../db/client';
import { messageOptOuts, notifications } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import { DomainError, notFound } from '../../common/errors';
import type { RequestMetaInfo } from '../../common/decorators';
import { principalUserId, type Principal } from '../../common/principal';
import { offsetOf, paginate, type PageQuery } from '../../common/pagination';
import { cairoToday, likeEscape } from '../../db/helpers';
import { config } from '../../config';
import { addDays, affected, isDuplicateOn, parseBound } from '../orders/ops-kit';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService, type OutboundChannel } from '../notifications/notifications.service';
import type { DeliveryReceipt } from '../notifications/providers/types';
import { ProviderRegistry } from '../notifications/providers/provider-registry';
import { cairoDaySql } from './cx.util';

type NotificationRow = typeof notifications.$inferSelect;

/** Providers that report delivery receipts — only their messages can time out into the SMS fallback. */
export const RECEIPT_PROVIDERS = ['whatsapp_cloud'];
/**
 * Messages a customer still gets after STOP: codes they asked for, replies to
 * their own messages and the opt-out confirmations themselves.
 */
const OPT_OUT_EXEMPT = /^(otp_|opt_out_ack$|opt_in_ack$|bot_reply$|ticket_reply$|user_invited$|temp_password$)/;
const SWEEP_BATCH = 100;
const DAY_MS = 86_400_000;

export type OptOutSource = 'WHATSAPP' | 'SMS' | 'BOT' | 'OPS';

export interface DeliveryStatsRow {
  total: number;
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  suppressed: number;
  fallbacks: number;
}

/**
 * Message delivery hardening on top of the notification queue:
 *  - per-phone opt-out (STOP / START) enforced before anything is queued,
 *  - delivery receipts (sent / delivered / read / failed) written to the log,
 *  - automatic SMS fallback when a WhatsApp message fails or is not delivered
 *    within `customer.whatsappFallbackMinutes`,
 *  - the Ops delivery-rate view.
 */
@Injectable()
export class MessagingService implements OnModuleInit {
  private readonly log = new Logger('Messaging');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly notifications: NotificationsService,
    private readonly providers: ProviderRegistry,
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.notifications.setDeliveryPolicy({
      suppress: (m) => this.suppressReason(m),
      maxAttempts: async () => (await this.settings.get('customer')).messageMaxAttempts,
      onFailed: async (row) => {
        await this.fallback(row, 'FAILED');
      },
    });
    this.jobs.register({ name: 'messaging.fallback', everySeconds: 60, timeoutSeconds: 60, run: () => this.fallbackSweep() });
  }

  // ------------------------------------------------------------------ opt-out

  private async suppressReason(m: { channel: OutboundChannel; to: string; template: string }): Promise<string | null> {
    if (m.channel === 'EMAIL' || OPT_OUT_EXEMPT.test(m.template)) return null;
    return (await this.isOptedOut(m.to)) ? 'OPTED_OUT: the recipient unsubscribed (STOP)' : null;
  }

  async isOptedOut(phone: string): Promise<boolean> {
    const [row] = await this.db.select({ id: messageOptOuts.id }).from(messageOptOuts).where(eq(messageOptOuts.phone, phone)).limit(1);
    return !!row;
  }

  /** Records STOP for a phone. Returns false when it was already opted out. */
  async optOut(rawPhone: string, source: OptOutSource, opts: { note?: string | null; principal?: Principal | null; meta?: RequestMetaInfo | null } = {}): Promise<boolean> {
    const phone = normalizeEgyptPhone(rawPhone);
    if (!phone) throw new DomainError('INVALID_PHONE', 'Enter a valid Egyptian mobile number', HttpStatus.BAD_REQUEST);
    try {
      await this.db.insert(messageOptOuts).values({ phone, source, note: opts.note?.trim().slice(0, 300) || null, createdById: principalUserId(opts.principal) });
    } catch (err) {
      if (isDuplicateOn(err, 'phone') || isDuplicateOn(err, 'message_opt_outs')) return false;
      throw err;
    }
    await this.audit.record(opts.principal ?? null, { action: 'messaging.opt_out', entity: 'MessageOptOut', entityId: phone, after: { phone, source } }, opts.meta ?? null);
    return true;
  }

  /** Records START (removes the opt-out). Returns false when the phone was not opted out. */
  async optIn(rawPhone: string, opts: { principal?: Principal | null; meta?: RequestMetaInfo | null } = {}): Promise<boolean> {
    const phone = normalizeEgyptPhone(rawPhone) ?? rawPhone;
    const res = await this.db.delete(messageOptOuts).where(eq(messageOptOuts.phone, phone));
    if (affected(res) !== 1) return false;
    await this.audit.record(opts.principal ?? null, { action: 'messaging.opt_in', entity: 'MessageOptOut', entityId: phone, before: { phone } }, opts.meta ?? null);
    return true;
  }

  async listOptOuts(q: PageQuery) {
    const where = q.q ? like(messageOptOuts.phone, `%${likeEscape(q.q.replace(/\s+/g, ''))}%`) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db.select().from(messageOptOuts).where(where).orderBy(desc(messageOptOuts.createdAt)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(messageOptOuts).where(where),
    ]);
    return paginate(rows, Number(n), q);
  }

  async removeOptOut(id: string, p: Principal, meta: RequestMetaInfo) {
    const [row] = await this.db.select().from(messageOptOuts).where(eq(messageOptOuts.id, id)).limit(1);
    if (!row) throw notFound('Opt-out', id);
    await this.optIn(row.phone, { principal: p, meta });
    return { ok: true, phone: row.phone };
  }

  // ------------------------------------------------------------------ receipts

  /** Applies provider delivery receipts to the message log. Unknown message ids are ignored. */
  async applyReceipts(receipts: DeliveryReceipt[]) {
    const tally = { matched: 0, delivered: 0, read: 0, failed: 0, unknown: 0 };
    for (const r of receipts) {
      const [row] = await this.db.select().from(notifications).where(eq(notifications.providerMessageId, r.providerMessageId.slice(0, 120))).limit(1);
      if (!row) {
        tally.unknown++;
        continue;
      }
      tally.matched++;
      if (r.status === 'delivered') {
        if (!row.deliveredAt) await this.db.update(notifications).set({ deliveredAt: r.at }).where(and(eq(notifications.id, row.id), isNull(notifications.deliveredAt)));
        tally.delivered++;
      } else if (r.status === 'read') {
        await this.db.update(notifications).set({ readAt: row.readAt ?? r.at, deliveredAt: row.deliveredAt ?? r.at }).where(eq(notifications.id, row.id));
        tally.read++;
      } else if (r.status === 'failed') {
        tally.failed++;
        // A failure after a delivery receipt is noise (WhatsApp never sends it); keep the delivered state.
        if (row.deliveredAt || row.readAt) continue;
        const error = `${r.error?.code ? `${r.error.code}: ` : ''}${r.error?.message ?? 'Delivery failed'}`.slice(0, 1000);
        const res = await this.db.update(notifications).set({ status: 'FAILED', error }).where(and(eq(notifications.id, row.id), eq(notifications.status, 'SENT')));
        if (affected(res) === 1) await this.fallback({ ...row, status: 'FAILED', error }, 'FAILED');
      }
    }
    return tally;
  }

  // ------------------------------------------------------------------ SMS fallback

  /**
   * Re-sends a WhatsApp message by SMS. The row is claimed first so a failed
   * receipt and the timeout sweep can never both send the SMS.
   */
  async fallback(row: NotificationRow, why: 'FAILED' | 'NOT_DELIVERED'): Promise<string | null> {
    if (row.channel !== 'WHATSAPP' || row.fallbackId) return null;
    const data = (row.data ?? {}) as Record<string, unknown>;
    if (data.noFallback || data.sensitive || data.fallbackOf || data.freeform) return null;
    if (row.provider === 'suppressed' || !/^\+\d{8,15}$/.test(row.recipient)) return null;
    const cx = await this.settings.get('customer');
    if (!cx.smsFallbackEnabled) return null;
    if (await this.isOptedOut(row.recipient)) return null;
    const claim = await this.db.update(notifications).set({ fallbackId: 'claiming' }).where(and(eq(notifications.id, row.id), isNull(notifications.fallbackId)));
    if (affected(claim) !== 1) return null;
    try {
      const id = await this.notifications.copy(row, { channel: 'SMS', data: { fallbackOf: row.id, fallbackReason: why } });
      await this.db.update(notifications).set({ fallbackId: id }).where(eq(notifications.id, row.id));
      return id;
    } catch (err) {
      await this.db.update(notifications).set({ fallbackId: null }).where(eq(notifications.id, row.id));
      this.log.error(`SMS fallback for ${row.id} failed: ${err instanceof Error ? err.message : err}`);
      return null;
    }
  }

  /** Job: WhatsApp messages with no delivery receipt after the configured window go out again by SMS. */
  async fallbackSweep(now = new Date()): Promise<string> {
    const cx = await this.settings.get('customer');
    if (!cx.smsFallbackEnabled || cx.whatsappFallbackMinutes <= 0) return 'off';
    const rows = await this.db
      .select()
      .from(notifications)
      .where(and(
        eq(notifications.status, 'SENT'),
        gte(notifications.createdAt, new Date(now.getTime() - DAY_MS)),
        eq(notifications.channel, 'WHATSAPP'),
        inArray(notifications.provider, RECEIPT_PROVIDERS),
        isNull(notifications.deliveredAt),
        isNull(notifications.readAt),
        isNull(notifications.fallbackId),
        lte(notifications.sentAt, new Date(now.getTime() - cx.whatsappFallbackMinutes * 60_000)),
      ))
      .orderBy(notifications.createdAt)
      .limit(SWEEP_BATCH);
    let sent = 0;
    for (const row of rows) if (await this.fallback(row, 'NOT_DELIVERED')) sent++;
    return rows.length ? `${sent} SMS fallback(s) for ${rows.length} undelivered WhatsApp message(s)` : 'idle';
  }

  // ------------------------------------------------------------------ delivery-rate view

  /** Sent / delivered / read / failed by channel, template and day for the Ops delivery view. */
  async stats(q: { from?: string; to?: string }) {
    const today = cairoToday();
    const from = parseBound(q.from ?? addDays(today, -6), 'from')!;
    const to = parseBound(q.to ?? today, 'to')!;
    if (to < from) throw new DomainError('INVALID_DATE', '"to" is before "from"', HttpStatus.BAD_REQUEST);
    if (to.getTime() - from.getTime() > 93 * DAY_MS) throw new DomainError('INVALID_DATE', 'Choose a range of at most 3 months', HttpStatus.BAD_REQUEST);
    const where = and(inArray(notifications.channel, ['SMS', 'WHATSAPP', 'EMAIL']), gte(notifications.createdAt, from), lt(notifications.createdAt, new Date(to.getTime() + 1)));
    const n = (expr: ReturnType<typeof sql>) => sql<number>`coalesce(sum(case when ${expr} then 1 else 0 end), 0)`.mapWith(Number);
    const measures = {
      total: count(),
      queued: n(sql`${notifications.status} = 'QUEUED'`),
      sent: n(sql`${notifications.sentAt} is not null`),
      delivered: n(sql`${notifications.deliveredAt} is not null or (${notifications.readAt} is not null and ${notifications.sentAt} is not null)`),
      read: n(sql`${notifications.readAt} is not null`),
      failed: n(sql`${notifications.status} = 'FAILED' and coalesce(${notifications.provider}, '') <> 'suppressed'`),
      suppressed: n(sql`${notifications.provider} = 'suppressed'`),
      fallbacks: n(sql`${notifications.fallbackId} is not null`),
    };
    const day = cairoDaySql(notifications.createdAt, from);
    const [byChannel, byTemplate, byDay, optOuts] = await Promise.all([
      this.db.select({ channel: notifications.channel, ...measures }).from(notifications).where(where).groupBy(notifications.channel),
      this.db
        .select({ channel: notifications.channel, template: notifications.template, ...measures })
        .from(notifications)
        .where(where)
        .groupBy(notifications.channel, notifications.template)
        .orderBy(desc(count()))
        .limit(200),
      this.db.select({ day, channel: notifications.channel, ...measures }).from(notifications).where(where).groupBy(day, notifications.channel).orderBy(day),
      this.db.select({ n: count() }).from(messageOptOuts),
    ]);
    const num = (r: Record<string, unknown>): DeliveryStatsRow => ({
      total: Number(r.total), queued: Number(r.queued), sent: Number(r.sent), delivered: Number(r.delivered), read: Number(r.read),
      failed: Number(r.failed), suppressed: Number(r.suppressed), fallbacks: Number(r.fallbacks),
    });
    const totals = byChannel.reduce<DeliveryStatsRow>(
      (acc, r) => {
        const v = num(r);
        for (const k of Object.keys(acc) as Array<keyof DeliveryStatsRow>) acc[k] += v[k];
        return acc;
      },
      { total: 0, queued: 0, sent: 0, delivered: 0, read: 0, failed: 0, suppressed: 0, fallbacks: 0 },
    );
    const cx = await this.settings.get('customer');
    const whatsapp = this.providers.whatsapp().name;
    return {
      from: cairoToday(from),
      to: cairoToday(to),
      totals,
      byChannel: byChannel.map((r) => ({ channel: r.channel, ...num(r) })),
      byTemplate: byTemplate.map((r) => ({ channel: r.channel, template: r.template, ...num(r) })),
      byDay: byDay.map((r) => ({ day: r.day, channel: r.channel, ...num(r) })),
      optOuts: Number(optOuts[0].n),
      providers: {
        sms: this.providers.sms().name,
        whatsapp,
        email: this.providers.email().name,
        /** WhatsApp receipts (delivered / read) only exist with the Cloud API; SMS gateways report "sent" only. */
        receipts: RECEIPT_PROVIDERS.includes(whatsapp) || whatsapp === 'console',
        webhookConfigured: !!process.env.WHATSAPP_APP_SECRET,
        webhookUrl: `${config.appUrl}/api/v1/integrations/whatsapp/webhook`,
      },
      fallback: { enabled: cx.smsFallbackEnabled, afterMinutes: cx.whatsappFallbackMinutes, maxAttempts: cx.messageMaxAttempts },
    };
  }
}
