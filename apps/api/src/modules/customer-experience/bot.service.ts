import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { and, count, desc, eq, gte, inArray, or } from 'drizzle-orm';
import { isValidTrackingNumber, normalizeEgyptPhone, ORDER_STATUS_LABELS, type Locale } from '@goturtle/shared';
import type { Db } from '../../db/client';
import { botMessages, botSessions, brands, notifications, orders } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { DomainError } from '../../common/errors';
import type { ActorContext } from '../../common/actor';
import type { RequestMetaInfo } from '../../common/decorators';
import { offsetOf, paginate } from '../../common/pagination';
import { cairoToday } from '../../db/helpers';
import { addDays, isDuplicateOn } from '../orders/ops-kit';
import type { OrderRow } from '../orders/order-factory.service';
import { SettingsService } from '../settings/settings.service';
import { NotificationsService } from '../notifications/notifications.service';
import { trackingUrl } from '../notifications/notifications.listener';
import { TrackingService } from '../tracking/tracking.service';
import { TicketsService } from '../tickets/tickets.service';
import { InboundService, type InboundInput } from '../delivery-integrity/inbound.service';
import { parseReply } from '../delivery-integrity/integrity.util';
import { ACTIVE_FOR_CUSTOMER, cleanText, customerPrincipal, PREFERENCES_EDITABLE, RESCHEDULABLE } from './cx.util';
import type { BotSessionsQuery, ReturnReason } from './customer-experience.dto';
import { MessagingService } from './messaging.service';
import { describePreferences, PreferencesService, type PreferenceValues } from './preferences.service';
import { REASON_LABELS, RETURN_BLOCK_MESSAGES, ReturnsService } from './returns.service';

export type BotChannel = 'WHATSAPP' | 'SIMULATOR';
type SessionRow = typeof botSessions.$inferSelect;
type State = 'IDLE' | 'PICK_ORDER' | 'RESCHEDULE_DAY' | 'PREFS_MENU' | 'PREFS_TEXT' | 'PREFS_WINDOW' | 'RETURN_REASON' | 'HUMAN';
type Intent = 'TRACK' | 'RESCHEDULE' | 'PREFS' | 'RETURN' | 'HUMAN';
interface Ctx {
  intent?: Intent;
  orderIds?: string[];
  orderId?: string;
  days?: string[];
  field?: 'leaveWithName' | 'landmark';
  reasons?: ReturnReason[];
  acked?: boolean;
}
export interface BotResult {
  sessionId: string | null;
  duplicate: boolean;
  rateLimited: boolean;
  intent: string;
  state: string;
  locale: Locale;
  replies: string[];
}

const META: RequestMetaInfo = { ip: null, userAgent: 'whatsapp-bot' };
const HUMAN_SESSION_MS = 24 * 3_600_000;
const QUESTION_TEMPLATES = ['confirm_delivery', 'attempt_verify', 'location_request'];
const QUESTION_WINDOW_MS = 48 * 3_600_000;

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** Lower-cased text with Arabic-Indic digits, tashkeel and alef/yaa variants folded. */
export function normalizeBotText(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[ً-ْـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/[.!?؟،,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectLocale(raw: string): Locale | null {
  if (/[؀-ۿ]/.test(raw)) return 'ar';
  if (/[a-z]{2,}/i.test(raw)) return 'en';
  return null;
}

const has = (text: string, words: string[]) => words.some((w) => text.includes(w));
const STOP_WORDS = ['stop', 'unsubscribe', 'stop all', 'الغاء الاشتراك', 'ايقاف', 'وقف الرسايل', 'وقف الرسائل', 'الغاء'];
const START_WORDS = ['start', 'subscribe', 'اشتراك', 'تفعيل'];
const MENU_WORDS = ['0', 'menu', 'hi', 'hello', 'hey', 'start', 'القائمه', 'قائمه', 'اهلا', 'مرحبا', 'السلام عليكم', 'هاي', 'رجوع', 'back'];

export function parseBotIntent(text: string): Intent | 'MENU' | null {
  if (MENU_WORDS.includes(text)) return 'MENU';
  const digit = /^([1-5])$/.exec(text)?.[1];
  if (digit) return (['TRACK', 'RESCHEDULE', 'PREFS', 'RETURN', 'HUMAN'] as const)[Number(digit) - 1];
  if (has(text, ['human', 'agent', 'person', 'support', 'someone', 'موظف', 'خدمه العملا', 'اكلم حد', 'حد يكلمني', 'عايز اكلم', 'عايزه اكلم', 'مساعده', 'شكوي'])) return 'HUMAN';
  if (has(text, ['return', 'refund', 'exchange', 'ارجاع', 'استرجاع', 'مرتجع', 'ارجع', 'استبدال', 'ابدل'])) return 'RETURN';
  if (has(text, ['resched', 'another day', 'change the day', 'change day', 'postpone', 'later', 'اجل', 'تاجيل', 'غير اليوم', 'يوم تاني', 'ميعاد', 'معاد', 'موعد'])) return 'RESCHEDULE';
  if (has(text, ['note', 'prefer', 'doorman', 'instruction', 'neighbour', 'neighbor', 'bell', 'ملاحظ', 'بواب', 'تعليمات', 'جار', 'جرس', 'اتصل قبل'])) return 'PREFS';
  if (has(text, ['track', 'where', 'status', 'order', 'parcel', 'shipment', 'فين', 'تتبع', 'شحن', 'طلب', 'اوردر', 'وصل'])) return 'TRACK';
  return null;
}

// ---------------------------------------------------------------------------
//  Copy (Egyptian Arabic + English)
// ---------------------------------------------------------------------------

const COPY = {
  menu: {
    ar: (name: string) => `أهلاً${name ? ` ${name}` : ''}، أنا مساعد جو ترتل. ابعت رقم اللي محتاجه:\n1. فين شحنتي؟\n2. تغيير يوم التوصيل\n3. تعليمات للمندوب\n4. إرجاع طلب\n5. أكلم موظف`,
    en: (name: string) => `Hi${name ? ` ${name}` : ''}, this is the GoTurtle assistant. Reply with a number:\n1. Where is my order?\n2. Change the delivery day\n3. Delivery instructions\n4. Return an order\n5. Talk to a person`,
  },
  short: {
    ar: () => 'مفهمتش قصدك. ابعت رقم:\n1 تتبع · 2 تغيير اليوم · 3 تعليمات · 4 إرجاع · 5 موظف',
    en: () => "Sorry, I didn't get that. Reply with a number:\n1 Track · 2 Change day · 3 Instructions · 4 Return · 5 Person",
  },
  noOrders: {
    ar: () => 'مش لاقيين شحنات جاية على الرقم ده دلوقتي. لو الطلب متسجل برقم تاني ابعتلنا منه، أو ابعت 5 تكلم موظف.',
    en: () => "We can't find any orders on the way for this number. If the order is under another number, message us from it — or reply 5 to talk to a person.",
  },
  noReturnable: {
    ar: () => 'مفيش طلبات اتسلمت قريب ينفع ترجعها من هنا. ابعت 5 لو محتاج تكلم موظف.',
    en: () => 'There are no recently delivered orders you can return from here. Reply 5 to talk to a person.',
  },
  pick: {
    ar: (lines: string) => `عندك أكتر من شحنة. ابعت رقم الشحنة اللي تقصدها:\n${lines}\n\n0 للقائمة`,
    en: (lines: string) => `You have more than one order. Reply with the number of the one you mean:\n${lines}\n\n0 for the menu`,
  },
  pickInvalid: { ar: () => 'ابعت رقم من القائمة اللي فوق، أو 0 للرجوع.', en: () => 'Reply with a number from the list above, or 0 to go back.' },
  track: {
    ar: (v: { tn: string; brand: string; status: string; when: string; link: string }) => `شحنتك ${v.tn}${v.brand ? ` من ${v.brand}` : ''}: ${v.status}.${v.when ? `\nميعاد التوصيل: ${v.when}.` : ''}\nتابعها لحظة بلحظة: ${v.link}`,
    en: (v: { tn: string; brand: string; status: string; when: string; link: string }) => `Your order ${v.tn}${v.brand ? ` from ${v.brand}` : ''}: ${v.status}.${v.when ? `\nDelivery day: ${v.when}.` : ''}\nFollow it live: ${v.link}`,
  },
  cannotReschedule: {
    ar: (status: string) => `الشحنة دي ${status} ومينفعش نغيّر يومها دلوقتي. ابعت 5 لو محتاج تكلم موظف.`,
    en: (status: string) => `This order is ${status.toLowerCase()}, so its day can't be changed now. Reply 5 to talk to a person.`,
  },
  days: {
    ar: (tn: string, lines: string) => `تحب نوصّل ${tn} يوم إيه؟\n${lines}\n\n0 للقائمة`,
    en: (tn: string, lines: string) => `Which day should we deliver ${tn}?\n${lines}\n\n0 for the menu`,
  },
  rescheduled: { ar: (day: string) => `تمام، هنوصّل شحنتك ${day}.`, en: (day: string) => `Done — we'll deliver your order on ${day}.` },
  prefsLocked: {
    ar: () => 'الشحنة خرجت للتوصيل خلاص ومينفعش نغيّر التعليمات. المندوب هيكلمك قبل ما يوصل.',
    en: () => "This order is already out for delivery, so the instructions can't be changed. The hero will call you.",
  },
  prefsMenu: {
    ar: (tn: string) => `تعليمات توصيل ${tn}. ابعت رقم:\n1. سيبها مع البواب\n2. اتصل بيا قبل ما توصل\n3. متضربش الجرس\n4. علامة مميزة أو ملاحظة للعنوان\n5. وقت مفضّل للتوصيل\n\n0 للقائمة`,
    en: (tn: string) => `Delivery instructions for ${tn}. Reply with a number:\n1. Leave it with the doorman\n2. Call me before arriving\n3. Don't ring the bell\n4. A landmark or address note\n5. Preferred delivery time\n\n0 for the menu`,
  },
  askDoorman: { ar: () => 'اسم البواب إيه؟', en: () => "What is the doorman's name?" },
  askLandmark: { ar: () => 'اكتب العلامة المميزة أو الملاحظة (مثلاً: جنب صيدلية العزبي).', en: () => 'Type the landmark or note (for example: next to El Ezaby pharmacy).' },
  askWindow: {
    ar: () => 'تحب التوصيل إمتى؟\n1. الصبح (9 - 1)\n2. بعد الضهر (1 - 5)\n3. بالليل (5 - 9)\n4. أي وقت',
    en: () => 'When do you prefer delivery?\n1. Morning (9 - 1)\n2. Afternoon (1 - 5)\n3. Evening (5 - 9)\n4. Any time',
  },
  prefsSaved: { ar: (_summary: string) => 'تمام، سجّلنا تعليماتك والمندوب هيشوفها قبل ما يوصلك.', en: (summary: string) => `Saved. The hero will see: ${summary}` },
  reasons: {
    ar: (tn: string, lines: string, fee: string) => `إيه سبب إرجاع ${tn}؟\n${lines}${fee ? `\n\n${fee}` : ''}\n\n0 للقائمة`,
    en: (tn: string, lines: string, fee: string) => `Why are you returning ${tn}?\n${lines}${fee ? `\n\n${fee}` : ''}\n\n0 for the menu`,
  },
  returnFee: {
    ar: (egp: string) => `مصاريف الإرجاع ${egp} جنيه بتدفعها للمندوب وهو بيستلم.`,
    en: (egp: string) => `The return fee is EGP ${egp}, paid to the hero at pickup.`,
  },
  returnDone: {
    ar: (code: string, approved: boolean) => (approved ? `تمام، طلب الإرجاع ${code} اتقبل وهنبعتلك مندوب يستلم الشحنة.` : `استلمنا طلب الإرجاع ${code}. المتجر هيراجعه وهنبلغك أول ما يرد.`),
    en: (code: string, approved: boolean) => (approved ? `Done — return ${code} is approved and a hero will come to collect the parcel.` : `We got your return request ${code}. The store will review it and we'll let you know.`),
  },
  returnBlocked: { ar: (why: string) => `مش هينفع نرجّع الطلب ده: ${why}`, en: (why: string) => `This order can't be returned: ${why}` },
  human: {
    ar: (code: string) => `وصّلناك بخدمة العملاء (تذكرة ${code}). موظف هيرد عليك هنا في أقرب وقت، واكتب أي تفاصيل تحب تضيفها.\n\n0 للقائمة`,
    en: (code: string) => `We've passed you to our support team (ticket ${code}). Someone will reply here soon — add any details you like.\n\n0 for the menu`,
  },
  humanNoOrder: {
    ar: (phone: string) => `مش لاقيين طلبات على الرقم ده عشان نفتحلك تذكرة.${phone ? ` كلمنا على ${phone}.` : ' ابعتلنا من الرقم المسجل على الطلب.'}`,
    en: (phone: string) => `We can't find an order for this number to open a ticket.${phone ? ` Please call us on ${phone}.` : ' Please message us from the number on your order.'}`,
  },
  humanAdded: { ar: () => 'ضفنا رسالتك للتذكرة.', en: () => 'Added to your ticket.' },
  slow: { ar: () => 'رسايل كتير ورا بعض. استنى دقيقة وجرب تاني.', en: () => 'Too many messages at once. Please wait a minute and try again.' },
  off: { ar: () => 'المساعد مش متاح دلوقتي. ابعت 5 أو كلم خدمة العملاء.', en: () => 'The assistant is not available right now. Please contact support.' },
  stopped: {
    ar: () => 'تم إيقاف رسايل التحديثات على الرقم ده. ابعت "تفعيل" في أي وقت عشان ترجعها.',
    en: () => 'You will no longer get update messages on this number. Send START any time to turn them back on.',
  },
  started: { ar: () => 'تمام، رجّعنا رسايل التحديثات على الرقم ده.', en: () => 'Done — update messages are back on for this number.' },
  failed: { ar: () => 'حصلت مشكلة عندنا. جرب تاني، أو ابعت 5 تكلم موظف.', en: () => 'Something went wrong on our side. Try again, or reply 5 to talk to a person.' },
} as const;

const REASON_ERRORS_AR: Record<string, string> = {
  RETURNS_DISABLED: 'المتجر مش بيقبل إرجاع عن طريق جو ترتل',
  NOT_RETURNABLE: 'النوع ده من الشحنات مبيترجعش',
  NOT_DELIVERED: 'الطلب لسه متسلمش',
  ALREADY_REQUESTED: 'فيه طلب إرجاع متسجل للطلب ده',
  WINDOW_CLOSED: 'مدة الإرجاع خلصت',
  TOO_MANY_REQUESTS: 'الطلب وصل لأقصى عدد طلبات إرجاع',
};

/**
 * WhatsApp assistant: a small menu-driven state machine, in Egyptian Arabic
 * and English. The phone number is the customer's identity (WhatsApp proves
 * it), so every action runs as that customer through the same services the
 * tracking page uses. Each inbound message id is handled once, each phone is
 * rate limited, and "talk to a person" opens a ticket with the transcript.
 */
@Injectable()
export class BotService {
  private readonly log = new Logger('Bot');
  private integrity: InboundService | null = null;

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly moduleRef: ModuleRef,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly tracking: TrackingService,
    private readonly tickets: TicketsService,
    private readonly messaging: MessagingService,
    private readonly preferences: PreferencesService,
    private readonly returns: ReturnsService,
  ) {}

  // ------------------------------------------------------------------ webhook routing

  /**
   * One customer message from the WhatsApp webhook. Shared locations and
   * replies to a question we asked (confirm / attempt check / pin request)
   * keep going to the delivery-integrity inbox; everything else is the bot's.
   */
  async inbound(input: InboundInput): Promise<Record<string, unknown>> {
    const phone = normalizeEgyptPhone(input.from) ?? (input.from.startsWith('+') ? input.from : `+${input.from}`).slice(0, 20);
    const text = input.text?.trim() ?? '';
    if (input.location || !text) return { handler: 'integrity', ...(await this.toIntegrity(input)) };
    const norm = normalizeBotText(text);
    const isCommand = STOP_WORDS.includes(norm) || START_WORDS.includes(norm);
    if (!isCommand) {
      const session = await this.findSession(phone, 'WHATSAPP');
      const inFlow = !!session && session.state !== 'IDLE' && !this.expired(session, (await this.settings.get('customer')).botSessionMinutes);
      if (!inFlow && parseReply(text, cairoToday()).kind !== 'UNKNOWN' && (await this.hasOpenQuestion(phone))) {
        return { handler: 'integrity', ...(await this.toIntegrity(input)) };
      }
    }
    const res = await this.handle({ channel: 'WHATSAPP', from: phone, text, providerMessageId: input.providerMessageId ?? null });
    return { handler: 'bot', sessionId: res.sessionId, duplicate: res.duplicate, intent: res.intent, replies: res.replies.length };
  }

  private async toIntegrity(input: InboundInput) {
    const integrity: InboundService = this.integrity ?? this.moduleRef.get(InboundService, { strict: false });
    this.integrity = integrity;
    return integrity.handle(input);
  }

  private async hasOpenQuestion(phone: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: notifications.id })
      .from(notifications)
      .where(and(eq(notifications.recipient, phone), inArray(notifications.template, QUESTION_TEMPLATES), gte(notifications.createdAt, new Date(Date.now() - QUESTION_WINDOW_MS))))
      .limit(1);
    return !!row;
  }

  // ------------------------------------------------------------------ conversation

  async handle(input: { channel: BotChannel; from: string; text: string; providerMessageId?: string | null }): Promise<BotResult> {
    const phone = normalizeEgyptPhone(input.from);
    if (!phone) throw new DomainError('INVALID_PHONE', 'Enter a valid Egyptian mobile number', HttpStatus.BAD_REQUEST);
    const cx = await this.settings.get('customer');
    const raw = cleanText(input.text, 1000) ?? '';
    const text = normalizeBotText(raw);
    let session = await this.session(phone, input.channel);
    const now = new Date();

    // Idempotency: a message id is stored (and answered) once.
    try {
      await this.db.insert(botMessages).values({ sessionId: session.id, direction: 'IN', body: raw || '-', providerMessageId: input.providerMessageId?.slice(0, 120) || null });
    } catch (err) {
      if (isDuplicateOn(err, 'providerMessageId') || isDuplicateOn(err, 'bot_messages')) return this.result(session, { duplicate: true });
      throw err;
    }

    const locale: Locale = detectLocale(raw) ?? session.locale;
    // Rate limit: a fixed one-minute window per phone.
    const fresh = !session.windowStartedAt || now.getTime() - session.windowStartedAt.getTime() >= 60_000;
    const windowCount = fresh ? 1 : session.windowCount + 1;
    const expired = this.expired(session, cx.botSessionMinutes);
    const base = { locale, windowStartedAt: fresh ? now : session.windowStartedAt, windowCount, lastInboundAt: now };
    if (windowCount > cx.botRateLimitPerMinute) {
      await this.db.update(botSessions).set(base).where(eq(botSessions.id, session.id));
      // One warning, then silence until the window ends.
      const replies = windowCount === cx.botRateLimitPerMinute + 1 ? [COPY.slow[locale]()] : [];
      return this.finish({ ...session, ...base }, input.channel, replies, 'RATE_LIMITED', { rateLimited: true });
    }
    session = { ...session, ...base, ...(expired ? { state: 'IDLE', context: null } : {}) };

    let out: { replies: string[]; state: State; context: Ctx | null; intent: string; ticketId?: string | null };
    try {
      if (STOP_WORDS.includes(text)) {
        await this.messaging.optOut(phone, input.channel === 'WHATSAPP' ? 'WHATSAPP' : 'BOT', { note: `Sent "${raw.slice(0, 40)}"` });
        out = { replies: [COPY.stopped[locale]()], state: 'IDLE', context: null, intent: 'STOP' };
      } else if (START_WORDS.includes(text) && (await this.messaging.isOptedOut(phone))) {
        await this.messaging.optIn(phone);
        out = { replies: [COPY.started[locale]()], state: 'IDLE', context: null, intent: 'START' };
      } else if (!cx.botEnabled) {
        out = { replies: [COPY.off[locale]()], state: 'IDLE', context: null, intent: 'DISABLED' };
      } else {
        out = await this.step(session, phone, raw, text, locale);
      }
    } catch (err) {
      if (!(err instanceof DomainError)) this.log.error(`bot ${session.id} failed: ${err instanceof Error ? err.stack : err}`);
      out = { replies: [err instanceof DomainError && locale === 'en' ? err.message : COPY.failed[locale]()], state: 'IDLE', context: null, intent: 'ERROR' };
    }
    const next = { ...base, state: out.state, context: out.context as Record<string, unknown> | null, ...(out.ticketId !== undefined ? { ticketId: out.ticketId } : {}) };
    await this.db.update(botSessions).set(next).where(eq(botSessions.id, session.id));
    return this.finish({ ...session, ...next }, input.channel, out.replies, out.intent);
  }

  private async step(session: SessionRow, phone: string, raw: string, text: string, locale: Locale) {
    const state = session.state as State;
    const ctx = (session.context ?? {}) as Ctx;
    const idle = (replies: string[], intent: string) => ({ replies, state: 'IDLE' as State, context: null, intent });
    const menuAsked = MENU_WORDS.includes(text);

    if (state === 'HUMAN' && session.ticketId && !menuAsked) {
      try {
        await this.tickets.reply(await this.principal(phone, session), session.ticketId, { body: raw }, META);
        return { replies: ctx.acked ? [] : [COPY.humanAdded[locale]()], state: 'HUMAN' as State, context: { ...ctx, acked: true }, intent: 'HUMAN_MESSAGE' };
      } catch {
        // Closed ticket: fall through to the menu logic below.
      }
    }
    if (menuAsked) return { ...idle([COPY.menu[locale](await this.firstName(phone))], 'MENU'), ticketId: null };

    if (state === 'PICK_ORDER' && ctx.intent && ctx.orderIds?.length) {
      const n = Number(/^(\d{1,2})$/.exec(text)?.[1] ?? 0);
      const orderId = ctx.orderIds[n - 1];
      if (!orderId) return { replies: [COPY.pickInvalid[locale]()], state, context: ctx, intent: 'PICK_INVALID' };
      return this.act(ctx.intent, await this.order(orderId, phone), phone, session, locale);
    }
    if (state === 'RESCHEDULE_DAY' && ctx.orderId && ctx.days?.length) {
      const day = ctx.days[Number(/^(\d)$/.exec(text)?.[1] ?? 0) - 1];
      if (!day) return { replies: [COPY.pickInvalid[locale]()], state, context: ctx, intent: 'PICK_INVALID' };
      const o = await this.order(ctx.orderId, phone);
      await this.tracking.reschedule(o.trackingNumber, { date: day, note: 'Asked on WhatsApp' }, await this.principal(phone, session, o));
      return idle([COPY.rescheduled[locale](this.dayLabel(day, locale))], 'RESCHEDULED');
    }
    if (state === 'PREFS_MENU' && ctx.orderId) {
      const n = Number(/^([1-5])$/.exec(text)?.[1] ?? 0);
      if (n === 1) return { replies: [COPY.askDoorman[locale]()], state: 'PREFS_TEXT' as State, context: { orderId: ctx.orderId, field: 'leaveWithName' as const }, intent: 'PREFS_DOORMAN' };
      if (n === 2) return idle([await this.patch(ctx.orderId, { callBeforeArrival: true }, phone, locale)], 'PREFS_SAVED');
      if (n === 3) return idle([await this.patch(ctx.orderId, { doNotRingBell: true }, phone, locale)], 'PREFS_SAVED');
      if (n === 4) return { replies: [COPY.askLandmark[locale]()], state: 'PREFS_TEXT' as State, context: { orderId: ctx.orderId, field: 'landmark' as const }, intent: 'PREFS_LANDMARK' };
      if (n === 5) return { replies: [COPY.askWindow[locale]()], state: 'PREFS_WINDOW' as State, context: { orderId: ctx.orderId }, intent: 'PREFS_WINDOW' };
      return { replies: [COPY.pickInvalid[locale]()], state, context: ctx, intent: 'PICK_INVALID' };
    }
    if (state === 'PREFS_TEXT' && ctx.orderId && ctx.field) {
      const value = cleanText(raw, ctx.field === 'leaveWithName' ? 100 : 200);
      if (!value) return { replies: [ctx.field === 'leaveWithName' ? COPY.askDoorman[locale]() : COPY.askLandmark[locale]()], state, context: ctx, intent: 'PREFS_TEXT' };
      const changes: Partial<PreferenceValues> = ctx.field === 'leaveWithName' ? { leaveWith: 'DOORMAN', leaveWithName: value } : { landmark: value };
      return idle([await this.patch(ctx.orderId, changes, phone, locale)], 'PREFS_SAVED');
    }
    if (state === 'PREFS_WINDOW' && ctx.orderId) {
      const window = (['MORNING', 'AFTERNOON', 'EVENING', 'ANY'] as const)[Number(/^([1-4])$/.exec(text)?.[1] ?? 0) - 1];
      if (!window) return { replies: [COPY.pickInvalid[locale]()], state, context: ctx, intent: 'PICK_INVALID' };
      return idle([await this.patch(ctx.orderId, { timeWindow: window }, phone, locale)], 'PREFS_SAVED');
    }
    if (state === 'RETURN_REASON' && ctx.orderId && ctx.reasons?.length) {
      const reason = ctx.reasons[Number(/^(\d)$/.exec(text)?.[1] ?? 0) - 1];
      if (!reason) return { replies: [COPY.pickInvalid[locale]()], state, context: ctx, intent: 'PICK_INVALID' };
      const o = await this.order(ctx.orderId, phone);
      try {
        const req = await this.returns.request(o.id, { type: 'RETURN', reason }, this.actor(o), 'WHATSAPP', META);
        return idle([COPY.returnDone[locale](req.code, req.status === 'APPROVED')], 'RETURN_REQUESTED');
      } catch (err) {
        if (err instanceof DomainError) return idle([COPY.returnBlocked[locale](this.blockText(err.code, err.message, locale))], 'RETURN_BLOCKED');
        throw err;
      }
    }

    // IDLE (or a broken flow): a tracking number, a menu number or a keyword.
    const tn = /\bgt\d{6,14}\b/i.exec(raw)?.[0]?.toUpperCase();
    if (tn && isValidTrackingNumber(tn)) {
      const [o] = await this.db.select().from(orders).where(and(eq(orders.trackingNumber, tn), this.mine(phone))).limit(1);
      if (o) return this.act('TRACK', o, phone, session, locale);
    }
    const intent = parseBotIntent(text);
    if (!intent || intent === 'MENU') {
      // First message of a conversation gets the full menu, later misses the short one.
      const greet = state === 'IDLE' && (!session.context || this.expired(session, 0)) && !(session.context as Ctx | null)?.acked;
      return { replies: [greet ? COPY.menu[locale](await this.firstName(phone)) : COPY.short[locale]()], state: 'IDLE' as State, context: { acked: true }, intent: 'UNKNOWN' };
    }
    if (intent === 'HUMAN') return this.human(session, phone, locale);

    const candidates = intent === 'RETURN' ? await this.delivered(phone) : await this.active(phone);
    if (!candidates.length) return idle([intent === 'RETURN' ? COPY.noReturnable[locale]() : COPY.noOrders[locale]()], `${intent}_NONE`);
    if (candidates.length === 1) return this.act(intent, candidates[0], phone, session, locale);
    const lines = candidates.map((o, i) => `${i + 1}. ${o.trackingNumber}${o.brandName ? ` — ${o.brandName}` : ''} (${ORDER_STATUS_LABELS[o.status][locale]})`).join('\n');
    return { replies: [COPY.pick[locale](lines)], state: 'PICK_ORDER' as State, context: { intent, orderIds: candidates.map((o) => o.id) }, intent: `${intent}_PICK` };
  }

  /** Runs a menu choice on one order. */
  private async act(intent: Intent, o: OrderRow & { brandName?: string | null }, phone: string, session: SessionRow, locale: Locale) {
    const idle = (replies: string[], name: string) => ({ replies, state: 'IDLE' as State, context: null, intent: name });
    const status = ORDER_STATUS_LABELS[o.status][locale];
    if (intent === 'TRACK') {
      const when = o.status === 'DELIVERED' || !o.scheduledDate ? '' : this.dayLabel(o.scheduledDate, locale);
      return idle([COPY.track[locale]({ tn: o.trackingNumber, brand: o.brandName ?? '', status, when, link: trackingUrl(o.trackingNumber) })], 'TRACK');
    }
    if (intent === 'RESCHEDULE') {
      if (!RESCHEDULABLE.includes(o.status)) return idle([COPY.cannotReschedule[locale](status)], 'RESCHEDULE_BLOCKED');
      const today = cairoToday();
      const days = [1, 2, 3].map((n) => addDays(today, n));
      const lines = days.map((d, i) => `${i + 1}. ${this.dayLabel(d, locale)}`).join('\n');
      return { replies: [COPY.days[locale](o.trackingNumber, lines)], state: 'RESCHEDULE_DAY' as State, context: { orderId: o.id, days }, intent: 'RESCHEDULE_ASK' };
    }
    if (intent === 'PREFS') {
      if (!PREFERENCES_EDITABLE.includes(o.status)) return idle([COPY.prefsLocked[locale]()], 'PREFS_LOCKED');
      return { replies: [COPY.prefsMenu[locale](o.trackingNumber)], state: 'PREFS_MENU' as State, context: { orderId: o.id }, intent: 'PREFS_ASK' };
    }
    if (intent === 'RETURN') {
      const view = await this.returns.customerView(o);
      if (!view.eligible) return idle([COPY.returnBlocked[locale](this.blockText(view.reason ?? '', RETURN_BLOCK_MESSAGES[view.reason ?? ''] ?? '', locale))], 'RETURN_BLOCKED');
      const reasons = view.policy.reasons;
      const lines = reasons.map((r, i) => `${i + 1}. ${REASON_LABELS[r][locale]}`).join('\n');
      const fee = view.fee && view.fee.returnCents > 0 ? COPY.returnFee[locale]((view.fee.returnCents / 100).toFixed(2).replace(/\.00$/, '')) : '';
      return { replies: [COPY.reasons[locale](o.trackingNumber, lines, fee)], state: 'RETURN_REASON' as State, context: { orderId: o.id, reasons }, intent: 'RETURN_ASK' };
    }
    return this.human(session, phone, locale);
  }

  /** Opens a support ticket with the conversation so far. */
  private async human(session: SessionRow, phone: string, locale: Locale) {
    const [o] = await this.db.select().from(orders).where(this.mine(phone)).orderBy(desc(orders.createdAt)).limit(1);
    if (!o) {
      const company = await this.settings.get('company');
      return { replies: [COPY.humanNoOrder[locale](company.supportPhone ?? '')], state: 'IDLE' as State, context: null, intent: 'HUMAN_NO_ORDER' };
    }
    const history = await this.db.select().from(botMessages).where(eq(botMessages.sessionId, session.id)).orderBy(desc(botMessages.createdAt), desc(botMessages.id)).limit(20);
    const transcript = history
      .reverse()
      .map((m) => `${m.direction === 'IN' ? 'Customer' : 'Assistant'}: ${m.body}`)
      .join('\n');
    const ticket = (await this.tickets.create(
      await this.principal(phone, session, o),
      {
        subject: `WhatsApp: ${o.recipientName} asked to talk to a person`.slice(0, 200),
        category: 'INQUIRY',
        body: `The customer asked for a person on ${session.channel === 'SIMULATOR' ? 'the bot simulator' : 'WhatsApp'} (${phone}).\n\nConversation so far:\n${transcript}`.slice(0, 5000),
        orderId: o.id,
      },
      META,
    )) as { id: string; code: string };
    return { replies: [COPY.human[locale](ticket.code)], state: 'HUMAN' as State, context: { acked: false }, intent: 'HUMAN', ticketId: ticket.id };
  }

  // ------------------------------------------------------------------ helpers

  private async patch(orderId: string, changes: Partial<PreferenceValues>, phone: string, locale: Locale): Promise<string> {
    const o = await this.order(orderId, phone);
    const saved = await this.preferences.patch(o.id, changes, this.actor(o), 'WHATSAPP');
    return COPY.prefsSaved[locale](describePreferences(saved) || '-');
  }

  private blockText(code: string, fallback: string, locale: Locale) {
    return locale === 'ar' ? (REASON_ERRORS_AR[code] ?? 'ابعت 5 تكلم موظف') : fallback || 'reply 5 to talk to a person';
  }

  private actor(o: Pick<OrderRow, 'recipientName'>): ActorContext {
    return { actorType: 'CUSTOMER', actorId: null, name: `${o.recipientName} (WhatsApp)` };
  }

  private async principal(phone: string, session: SessionRow, o?: Pick<OrderRow, 'recipientName' | 'customerId'>) {
    const order = o ?? (await this.db.select().from(orders).where(this.mine(phone)).orderBy(desc(orders.createdAt)).limit(1))[0];
    return customerPrincipal(phone, order?.recipientName ?? 'Customer', order?.customerId ?? session.customerId ?? null);
  }

  private mine(phone: string) {
    return or(eq(orders.recipientPhone, phone), eq(orders.recipientAltPhone, phone))!;
  }

  private async order(orderId: string, phone: string): Promise<OrderRow> {
    const [o] = await this.db.select().from(orders).where(and(eq(orders.id, orderId), this.mine(phone))).limit(1);
    if (!o) throw new DomainError('ORDER_NOT_FOUND', 'That order is no longer available', HttpStatus.NOT_FOUND);
    return o;
  }

  private async withBrand(where: ReturnType<typeof and>, order: 'updated' | 'delivered') {
    const rows = await this.db
      .select({ o: orders, brandName: brands.name })
      .from(orders)
      .innerJoin(brands, eq(brands.id, orders.brandId))
      .where(where)
      .orderBy(order === 'updated' ? desc(orders.updatedAt) : desc(orders.deliveredAt))
      .limit(5);
    return rows.map((r) => ({ ...r.o, brandName: r.brandName as string | null }));
  }

  private active(phone: string) {
    return this.withBrand(and(this.mine(phone), inArray(orders.status, ACTIVE_FOR_CUSTOMER), inArray(orders.type, ['DELIVERY', 'EXCHANGE'])), 'updated');
  }

  private delivered(phone: string) {
    return this.withBrand(
      and(this.mine(phone), eq(orders.status, 'DELIVERED'), inArray(orders.type, ['DELIVERY', 'EXCHANGE']), gte(orders.deliveredAt, new Date(Date.now() - 90 * 86_400_000))),
      'delivered',
    );
  }

  private async firstName(phone: string): Promise<string> {
    const [o] = await this.db.select({ name: orders.recipientName }).from(orders).where(this.mine(phone)).orderBy(desc(orders.createdAt)).limit(1);
    return o?.name?.trim().split(/\s+/)[0] ?? '';
  }

  private dayLabel(day: string, locale: Locale) {
    return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`));
  }

  private expired(s: SessionRow, minutes: number): boolean {
    if (!s.lastInboundAt) return true;
    const ttl = s.state === 'HUMAN' ? HUMAN_SESSION_MS : minutes * 60_000;
    return Date.now() - s.lastInboundAt.getTime() > ttl;
  }

  private async findSession(phone: string, channel: BotChannel) {
    const [s] = await this.db.select().from(botSessions).where(and(eq(botSessions.phone, phone), eq(botSessions.channel, channel))).limit(1);
    return s ?? null;
  }

  private async session(phone: string, channel: BotChannel): Promise<SessionRow> {
    const found = await this.findSession(phone, channel);
    if (found) return found;
    const [o] = await this.db.select({ customerId: orders.customerId }).from(orders).where(this.mine(phone)).orderBy(desc(orders.createdAt)).limit(1);
    try {
      await this.db.insert(botSessions).values({ phone, channel, customerId: o?.customerId ?? null });
    } catch (err) {
      if (!isDuplicateOn(err, 'bot_session_phone_uq')) throw err;
    }
    return (await this.findSession(phone, channel))!;
  }

  /** Stores the replies and, on WhatsApp, sends them (free-form, inside the 24 h customer window). */
  private async finish(session: SessionRow, channel: BotChannel, replies: string[], intent: string, extra: Partial<BotResult> = {}): Promise<BotResult> {
    if (replies.length) {
      await this.db.insert(botMessages).values(replies.map((body) => ({ sessionId: session.id, direction: 'OUT', body, intent })));
      if (channel === 'WHATSAPP') {
        for (const text of replies) {
          await this.notifications
            .queue({ channel: 'WHATSAPP', to: session.phone, template: 'bot_reply', locale: session.locale, vars: { text }, data: { freeform: true, noFallback: true, bot: true, sessionId: session.id } })
            .catch((err) => this.log.error(`bot reply to ${session.id} was not queued: ${err instanceof Error ? err.message : err}`));
        }
      }
    }
    return this.result(session, { replies, intent, ...extra });
  }

  private result(session: SessionRow, extra: Partial<BotResult>): BotResult {
    return { sessionId: session.id, duplicate: false, rateLimited: false, intent: 'NONE', state: session.state, locale: session.locale, replies: [], ...extra };
  }

  // ------------------------------------------------------------------ Ops views

  async simulate(phone: string, text: string) {
    const res = await this.handle({ channel: 'SIMULATOR', from: phone, text });
    return { ...res, messages: res.sessionId ? await this.messages(res.sessionId) : [] };
  }

  async reset(rawPhone: string) {
    const phone = normalizeEgyptPhone(rawPhone);
    if (!phone) throw new DomainError('INVALID_PHONE', 'Enter a valid Egyptian mobile number', HttpStatus.BAD_REQUEST);
    await this.db.delete(botSessions).where(and(eq(botSessions.phone, phone), eq(botSessions.channel, 'SIMULATOR')));
    return { ok: true };
  }

  async sessions(q: BotSessionsQuery) {
    const where = q.channel ? eq(botSessions.channel, q.channel) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db.select().from(botSessions).where(where).orderBy(desc(botSessions.lastInboundAt)).limit(q.pageSize).offset(offsetOf(q)),
      this.db.select({ n: count() }).from(botSessions).where(where),
    ]);
    return paginate(rows.map((s) => ({ id: s.id, phone: s.phone, channel: s.channel, locale: s.locale, state: s.state, ticketId: s.ticketId, lastInboundAt: s.lastInboundAt, createdAt: s.createdAt })), Number(n), q);
  }

  async messages(sessionId: string) {
    const rows = await this.db.select().from(botMessages).where(eq(botMessages.sessionId, sessionId)).orderBy(desc(botMessages.createdAt), desc(botMessages.id)).limit(200);
    return rows.reverse().map((m) => ({ id: m.id, direction: m.direction, body: m.body, intent: m.intent, createdAt: m.createdAt }));
  }
}

