import { and, desc, eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { cairoToday } from '../src/db/helpers';
import { addDays } from '../src/modules/orders/ops-kit';
import { SettingsService } from '../src/modules/settings/settings.service';
import { normalizeBotText, parseBotIntent } from '../src/modules/customer-experience/bot.service';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { API, cxBrand, cxOrder, cxPhone, local, postWebhook, waBody, waText } from './customer-factories';

describe('Customer experience — WhatsApp bot (e2e)', () => {
  let t: TestContext;
  let brand: Awaited<ReturnType<typeof cxBrand>>;

  beforeAll(async () => {
    t = await bootTestApp();
    brand = await cxBrand(t);
  });
  afterAll(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    await t.close();
  });

  /** Talks to the bot through the Ops simulator and returns the replies of that turn. */
  async function say(phone: string, text: string): Promise<{ replies: string[]; intent: string; state: string; body: Record<string, unknown> }> {
    const ops = await t.as('ops');
    const res = await ops.post(`${API}/bot/simulate`).send({ phone: local(phone), text });
    expect(res.status).toBe(200);
    return { replies: res.body.replies, intent: res.body.intent, state: res.body.state, body: res.body };
  }

  it('understands Arabic and English keywords and menu numbers', () => {
    expect(normalizeBotText('  فين   شحنتى؟ ')).toBe('فين شحنتي');
    expect(normalizeBotText('٣')).toBe('3');
    expect(parseBotIntent('1')).toBe('TRACK');
    expect(parseBotIntent('5')).toBe('HUMAN');
    expect(parseBotIntent(normalizeBotText('فين الأوردر بتاعي'))).toBe('TRACK');
    expect(parseBotIntent(normalizeBotText('عايز ارجع الطلب'))).toBe('RETURN');
    expect(parseBotIntent('i want to talk to a person')).toBe('HUMAN');
    expect(parseBotIntent('can you deliver another day')).toBe('RESCHEDULE');
    expect(parseBotIntent('menu')).toBe('MENU');
    expect(parseBotIntent('banana')).toBeNull();
  });

  it('greets with the menu, then answers unknown input with the short menu', async () => {
    const phone = cxPhone();
    await cxOrder(t, { brandId: brand.id, phone, name: 'Salma Adel', status: 'RECEIVED_AT_HUB' });
    const first = await say(phone, 'Hello there');
    expect(first.replies[0]).toContain('Hi Salma');
    expect(first.replies[0]).toContain('1. Where is my order?');
    const again = await say(phone, 'banana');
    expect(again.replies[0]).toContain("Sorry, I didn't get that");
    const ar = await say(phone, 'السلام عليكم');
    expect(ar.replies[0]).toContain('أهلاً Salma');
    expect(ar.body.locale).toBe('ar');
  });

  it('tracks the only active order, or asks which one when there are several', async () => {
    const phone = cxPhone();
    const a = await cxOrder(t, { brandId: brand.id, phone, status: 'RECEIVED_AT_HUB' });
    const one = await say(phone, 'where is my order');
    expect(one.intent).toBe('TRACK');
    expect(one.replies[0]).toContain(a.trackingNumber);
    expect(one.replies[0]).toContain('/t/');

    const b = await cxOrder(t, { brandId: brand.id, phone, status: 'CREATED' });
    const pick = await say(phone, '1');
    expect(pick.state).toBe('PICK_ORDER');
    expect(pick.replies[0]).toContain(a.trackingNumber);
    expect(pick.replies[0]).toContain(b.trackingNumber);
    expect((await say(phone, '9')).intent).toBe('PICK_INVALID');
    const lines = pick.replies[0].split('\n');
    const index = lines.findIndex((l) => l.includes(b.trackingNumber));
    const chosen = await say(phone, lines[index].slice(0, 1));
    expect(chosen.replies[0]).toContain(b.trackingNumber);
    expect(chosen.state).toBe('IDLE');

    // A tracking number in the message goes straight to that order — only if it is theirs.
    expect((await say(phone, `status of ${a.trackingNumber}?`)).replies[0]).toContain(a.trackingNumber);
    const strangers = await cxOrder(t, { brandId: brand.id, status: 'CREATED' });
    expect((await say(phone, strangers.trackingNumber)).replies[0]).not.toContain(strangers.trackingNumber);
  });

  it('reschedules to a day the customer picks', async () => {
    const phone = cxPhone();
    const o = await cxOrder(t, { brandId: brand.id, phone, status: 'RECEIVED_AT_HUB' });
    const ask = await say(phone, '2');
    expect(ask.state).toBe('RESCHEDULE_DAY');
    const done = await say(phone, '2');
    expect(done.intent).toBe('RESCHEDULED');
    const [row] = await t.db.select().from(s.orders).where(eq(s.orders.id, o.id));
    expect(row.scheduledDate).toBe(addDays(cairoToday(), 2));
  });

  it('records delivery instructions one at a time', async () => {
    const phone = cxPhone();
    const o = await cxOrder(t, { brandId: brand.id, phone, status: 'PICKED_UP' });
    expect((await say(phone, '3')).state).toBe('PREFS_MENU');
    expect((await say(phone, '1')).state).toBe('PREFS_TEXT');
    const saved = await say(phone, 'Am Sayed');
    expect(saved.intent).toBe('PREFS_SAVED');
    expect(saved.replies[0]).toContain('leave with the doorman (Am Sayed)');
    await say(phone, '3');
    await say(phone, '2');
    const [p] = await t.db.select().from(s.orderDeliveryPreferences).where(eq(s.orderDeliveryPreferences.orderId, o.id));
    expect(p).toMatchObject({ leaveWith: 'DOORMAN', leaveWithName: 'Am Sayed', callBeforeArrival: true, source: 'WHATSAPP' });
  });

  it('takes a return request for a delivered order', async () => {
    const phone = cxPhone();
    const o = await cxOrder(t, { brandId: brand.id, locationId: brand.locationId, phone, status: 'DELIVERED', deliveredAt: new Date(Date.now() - 86_400_000) });
    const ask = await say(phone, 'I want to return it');
    expect(ask.state).toBe('RETURN_REASON');
    expect(ask.replies[0]).toContain('arrived damaged');
    const done = await say(phone, '1');
    expect(done.intent).toBe('RETURN_REQUESTED');
    const [req] = await t.db.select().from(s.returnRequests).where(eq(s.returnRequests.orderId, o.id));
    expect(req).toMatchObject({ source: 'WHATSAPP', reason: 'DAMAGED', status: 'REQUESTED' });
    expect(done.replies[0]).toContain(req.code);
    // Asking again explains why not.
    expect((await say(phone, '4')).intent).toBe('RETURN_BLOCKED');
  });

  it('hands over to a person with the transcript and forwards later messages to the ticket', async () => {
    const phone = cxPhone();
    const o = await cxOrder(t, { brandId: brand.id, phone, status: 'RECEIVED_AT_HUB' });
    await say(phone, 'where is my parcel');
    const human = await say(phone, '5');
    expect(human.state).toBe('HUMAN');
    const [ticket] = await t.db.select().from(s.tickets).where(eq(s.tickets.orderId, o.id)).orderBy(desc(s.tickets.createdAt)).limit(1);
    expect(human.replies[0]).toContain(ticket.code);
    const msgs = await t.db.select().from(s.ticketMessages).where(eq(s.ticketMessages.ticketId, ticket.id));
    expect(msgs[0].body).toContain('Customer: where is my parcel');
    expect(msgs[0].body).toContain('Assistant: ');

    const follow = await say(phone, 'It was supposed to come yesterday');
    expect(follow.intent).toBe('HUMAN_MESSAGE');
    const after = await t.db.select().from(s.ticketMessages).where(eq(s.ticketMessages.ticketId, ticket.id));
    expect(after.map((m) => m.body)).toContain('It was supposed to come yesterday');
    expect((await say(phone, 'menu')).state).toBe('IDLE');
  });

  it('tells unknown numbers it has no orders', async () => {
    const res = await say(cxPhone(), '1');
    expect(res.intent).toBe('TRACK_NONE');
  });

  it('rate-limits a phone: one warning, then silence', async () => {
    const settings = t.app.get(SettingsService);
    await settings.set('customer', { botRateLimitPerMinute: 3 }, null);
    try {
      const phone = cxPhone();
      for (let i = 0; i < 3; i++) expect((await say(phone, 'banana')).body.rateLimited).toBe(false);
      const warned = await say(phone, 'banana');
      expect(warned.body.rateLimited).toBe(true);
      expect(warned.replies[0]).toContain('Too many messages');
      expect((await say(phone, 'banana')).replies).toEqual([]);
    } finally {
      await settings.set('customer', { botRateLimitPerMinute: 12 }, null);
    }
  });

  it('answers real WhatsApp messages once per message id, with free-form replies', async () => {
    const phone = cxPhone();
    const o = await cxOrder(t, { brandId: brand.id, phone, status: 'RECEIVED_AT_HUB' });
    const body = waText(phone, 'فين شحنتي', 'wamid.cx.bot.1');
    const res = await postWebhook(t, body);
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({ handler: 'bot', duplicate: false, intent: 'TRACK' });
    const dup = await postWebhook(t, body);
    expect(dup.body.results[0]).toMatchObject({ handler: 'bot', duplicate: true });

    const [session] = await t.db.select().from(s.botSessions).where(and(eq(s.botSessions.phone, phone), eq(s.botSessions.channel, 'WHATSAPP')));
    const inbound = await t.db.select().from(s.botMessages).where(and(eq(s.botMessages.sessionId, session.id), eq(s.botMessages.direction, 'IN')));
    expect(inbound).toHaveLength(1);
    const sent = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, phone), eq(s.notifications.template, 'bot_reply')));
    expect(sent).toHaveLength(1);
    expect(sent[0].channel).toBe('WHATSAPP');
    expect(sent[0].body).toContain(o.trackingNumber);
    expect(sent[0].body).toContain('شحنتك');
    expect(sent[0].data).toMatchObject({ freeform: true, noFallback: true });
  });

  it('leaves shared locations to the delivery-integrity inbox', async () => {
    const phone = cxPhone();
    const body = waBody({ messages: [{ from: phone.replace('+', ''), id: 'wamid.cx.loc.1', timestamp: String(Math.floor(Date.now() / 1000)), type: 'location', location: { latitude: 30.05, longitude: 31.33 } }] });
    const res = await postWebhook(t, body);
    expect(res.status).toBe(200);
    expect(res.body.results[0].handler).toBe('integrity');
  });

  it('simulator and conversation views are Ops-only and validate input', async () => {
    const ops = await t.as('ops');
    expect((await ops.post(`${API}/bot/simulate`).send({ phone: '123', text: 'hi' })).body.code).toBe('INVALID_PHONE');
    expect((await ops.post(`${API}/bot/simulate`).send({ phone: '01012345678', text: '' })).status).toBe(400);
    const brandAgent = await t.as('brandNile');
    expect((await brandAgent.post(`${API}/bot/simulate`).send({ phone: '01012345678', text: 'hi' })).status).toBe(403);
    expect((await brandAgent.get(`${API}/bot/sessions`)).status).toBe(403);

    const phone = cxPhone();
    const turn = await say(phone, 'hi');
    expect(turn.body.messages).toHaveLength(2);
    const list = await ops.get(`${API}/bot/sessions`).query({ channel: 'SIMULATOR' });
    expect(list.body.data.some((x: { phone: string }) => x.phone === phone)).toBe(true);
    const reset = await ops.post(`${API}/bot/simulate/reset`).send({ phone: local(phone) });
    expect(reset.status).toBe(200);
    const [gone] = await t.db.select().from(s.botSessions).where(and(eq(s.botSessions.phone, phone), eq(s.botSessions.channel, 'SIMULATOR')));
    expect(gone).toBeUndefined();
  });
});
