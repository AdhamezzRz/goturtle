import { and, eq, like } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { NotificationsService, backoffMs } from '../src/modules/notifications/notifications.service';
import { ProviderRegistry } from '../src/modules/notifications/providers/provider-registry';
import { parseWhatsAppStatuses, whatsAppCloudPayload } from '../src/modules/notifications/providers/implementations';
import { ProviderError, type WhatsAppProvider } from '../src/modules/notifications/providers/types';
import { SettingsService } from '../src/modules/settings/settings.service';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { API, cxPhone, local, messaging, notification, postWebhook, sentWhatsApp, waBody, waStatus, waText } from './customer-factories';

describe('Customer experience — WhatsApp / SMS delivery (e2e)', () => {
  let t: TestContext;

  beforeAll(async () => {
    t = await bootTestApp();
  });
  afterAll(async () => {
    delete process.env.WHATSAPP_APP_SECRET;
    await t.close();
  });

  const fallbacksOf = (id: string) => t.db.select().from(s.notifications).where(like(s.notifications.data, `%"fallbackOf":"${id}"%`));

  describe('WhatsApp Cloud payloads', () => {
    it('sends business messages as approved templates with ordered parameters', () => {
      const body = whatsAppCloudPayload(
        { to: '+201012345678', body: 'ignored', template: { name: 'out_for_delivery', locale: 'ar', params: ['Salma', 'GT123\nnext line'] } },
        { WHATSAPP_CLOUD_TEMPLATE_PREFIX: 'gt_', WHATSAPP_CLOUD_LANG_AR: 'ar_EG' } as NodeJS.ProcessEnv,
      );
      expect(body).toEqual({
        messaging_product: 'whatsapp',
        to: '201012345678',
        type: 'template',
        template: { name: 'gt_out_for_delivery', language: { code: 'ar_EG' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Salma' }, { type: 'text', text: 'GT123 next line' }] }] },
      });
    });

    it('sends free-form text for replies and when templates are switched off', () => {
      expect(whatsAppCloudPayload({ to: '+201012345678', body: 'Hello' }, {} as NodeJS.ProcessEnv)).toMatchObject({ type: 'text', text: { body: 'Hello' } });
      expect(whatsAppCloudPayload({ to: '+201012345678', body: 'Hello', template: { name: 'x', locale: 'en', params: [] } }, { WHATSAPP_CLOUD_TEMPLATES: 'off' } as NodeJS.ProcessEnv)).toMatchObject({ type: 'text' });
    });

    it('parses sent / delivered / read / failed receipts and ignores anything else', () => {
      const body = waBody({
        statuses: [
          { id: 'wamid.A', status: 'failed', timestamp: '1765180800', errors: [{ code: 131026, title: 'Message undeliverable' }] },
          { id: 'wamid.B', status: 'deleted' },
          { status: 'read' },
        ],
      });
      const receipts = parseWhatsAppStatuses(body);
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({ providerMessageId: 'wamid.A', status: 'failed', error: { code: 131026, message: 'Message undeliverable' } });
    });
  });

  describe('receipt webhook', () => {
    it('rejects unsigned or wrongly signed calls', async () => {
      const body = waStatus('wamid.none', 'delivered');
      expect((await postWebhook(t, body, { signature: 'sha256=00' })).status).toBe(401);
      const missing = await t.http().post(`${API}/integrations/whatsapp/webhook`).send(body);
      expect(missing.status).toBe(401);
      expect(missing.body.code).toBe('INVALID_SIGNATURE');
    });

    it('answers the Meta verification handshake only with the right token', async () => {
      process.env.WHATSAPP_VERIFY_TOKEN = 'cx-verify';
      const ok = await t.http().get(`${API}/integrations/whatsapp/webhook`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'cx-verify', 'hub.challenge': '4242' });
      expect(ok.status).toBe(200);
      expect(ok.text).toBe('4242');
      const bad = await t.http().get(`${API}/integrations/whatsapp/webhook`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '4242' });
      expect(bad.status).toBe(403);
      delete process.env.WHATSAPP_VERIFY_TOKEN;
    });

    it('records delivered and read receipts on the message log', async () => {
      const id = await sentWhatsApp(t, { providerMessageId: 'wamid.cx.read.1' });
      const res = await postWebhook(t, waStatus('wamid.cx.read.1', 'delivered'));
      expect(res.status).toBe(200);
      expect(res.body.receipts).toMatchObject({ matched: 1, delivered: 1 });
      expect((await notification(t, id)).deliveredAt).toBeTruthy();

      await postWebhook(t, waStatus('wamid.cx.read.1', 'read'));
      const row = await notification(t, id);
      expect(row.readAt).toBeTruthy();
      expect(row.status).toBe('SENT');

      // A late "failed" after delivery is ignored; unknown ids are counted, not errors.
      await postWebhook(t, waStatus('wamid.cx.read.1', 'failed'));
      expect((await notification(t, id)).status).toBe('SENT');
      const unknown = await postWebhook(t, waStatus('wamid.cx.unknown', 'delivered'));
      expect(unknown.body.receipts).toMatchObject({ matched: 0, unknown: 1 });
    });

    it('marks a failed WhatsApp as failed and re-sends it once by SMS', async () => {
      const to = cxPhone();
      const id = await sentWhatsApp(t, { to, providerMessageId: 'wamid.cx.fail.1' });
      const res = await postWebhook(t, waStatus('wamid.cx.fail.1', 'failed', { errors: [{ code: 131026, title: 'Message undeliverable' }] }));
      expect(res.body.receipts.failed).toBe(1);
      const row = await notification(t, id);
      expect(row.status).toBe('FAILED');
      expect(row.error).toContain('131026');
      expect(row.fallbackId).toBeTruthy();

      const copies = await fallbacksOf(id);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({ channel: 'SMS', recipient: to, status: 'QUEUED', template: 'out_for_delivery', body: row.body });

      // The same receipt delivered twice does not send a second SMS.
      await postWebhook(t, waStatus('wamid.cx.fail.1', 'failed'));
      expect(await fallbacksOf(id)).toHaveLength(1);
    });
  });

  describe('SMS fallback after the delivery window', () => {
    afterAll(() => t.app.get(SettingsService).set('customer', { smsFallbackEnabled: true, whatsappFallbackMinutes: 15 }, null));

    it('re-sends undelivered WhatsApp messages by SMS once the window passes, and only once', async () => {
      const cx = await t.app.get(SettingsService).get('customer');
      expect(cx.whatsappFallbackMinutes).toBe(15);
      const late = await sentWhatsApp(t, { sentMinutesAgo: 20 });
      const fresh = await sentWhatsApp(t, { sentMinutesAgo: 5 });
      const delivered = await sentWhatsApp(t, { sentMinutesAgo: 20, providerMessageId: 'wamid.cx.ok.1' });
      await postWebhook(t, waStatus('wamid.cx.ok.1', 'delivered'));
      const otherProvider = await sentWhatsApp(t, { sentMinutesAgo: 20, provider: 'twilio' });

      await messaging(t).fallbackSweep();
      expect(await fallbacksOf(late)).toHaveLength(1);
      expect((await fallbacksOf(late))[0].data).toMatchObject({ fallbackReason: 'NOT_DELIVERED' });
      expect(await fallbacksOf(fresh)).toHaveLength(0);
      expect(await fallbacksOf(delivered)).toHaveLength(0);
      expect(await fallbacksOf(otherProvider)).toHaveLength(0); // no receipts from that provider: never "undelivered"

      await messaging(t).fallbackSweep();
      expect(await fallbacksOf(late)).toHaveLength(1);
    });

    it('does nothing when the fallback is switched off', async () => {
      await t.app.get(SettingsService).set('customer', { smsFallbackEnabled: false }, null);
      const late = await sentWhatsApp(t, { sentMinutesAgo: 30 });
      expect(await messaging(t).fallbackSweep()).toBe('off');
      expect(await fallbacksOf(late)).toHaveLength(0);
    });
  });

  describe('retries with backoff', () => {
    let original: WhatsAppProvider;
    beforeAll(() => {
      original = t.app.get(ProviderRegistry).whatsapp();
    });
    afterEach(() => t.app.get(ProviderRegistry).use({ whatsapp: original }));

    it('waits longer after each failed attempt', () => {
      expect([1, 2, 3, 4].map(backoffMs)).toEqual([60_000, 300_000, 900_000, 1_800_000]);
      expect(backoffMs(99)).toBe(4 * 3_600_000);
    });

    it('re-queues a temporary failure with the next attempt time, and falls back to SMS on a permanent one', async () => {
      const flaky: WhatsAppProvider = { name: 'whatsapp_cloud', sendWhatsApp: async () => { throw new ProviderError('WhatsApp Cloud 130429: rate limit', true, 130429); } };
      t.app.get(ProviderRegistry).use({ whatsapp: flaky });
      const to = cxPhone();
      const queued = await t.app.get(NotificationsService).sendNow({ channel: 'WHATSAPP', to, template: 'delivered', locale: 'ar', vars: { name: 'Salma', tn: 'GT1', brand: 'Nile', link: 'x' } });
      const after1 = await notification(t, queued.id);
      expect(after1.status).toBe('QUEUED');
      expect(after1.attempts).toBe(1);
      expect(after1.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now() + 50_000);

      const dead: WhatsAppProvider = { name: 'whatsapp_cloud', sendWhatsApp: async () => { throw new ProviderError('WhatsApp Cloud 131026: undeliverable', false, 131026); } };
      t.app.get(ProviderRegistry).use({ whatsapp: dead });
      const failed = await t.app.get(NotificationsService).sendNow({ channel: 'WHATSAPP', to, template: 'delivered', locale: 'ar', vars: { name: 'Salma', tn: 'GT2', brand: 'Nile', link: 'x' } });
      const row = await notification(t, failed.id);
      expect(row.status).toBe('FAILED');
      expect(row.fallbackId).toBeTruthy();
      expect((await fallbacksOf(failed.id))[0]).toMatchObject({ channel: 'SMS', recipient: to });
    });
  });

  describe('opt-out (STOP / START)', () => {
    it('stops update messages after STOP on WhatsApp, keeps codes, and START turns them back on', async () => {
      const phone = cxPhone();
      const stop = await postWebhook(t, waText(phone, 'STOP'));
      expect(stop.status).toBe(200);
      const [row] = await t.db.select().from(s.messageOptOuts).where(eq(s.messageOptOuts.phone, phone));
      expect(row).toMatchObject({ phone, source: 'WHATSAPP' });

      const n = t.app.get(NotificationsService);
      const update = await notification(t, await n.queue({ channel: 'WHATSAPP', to: phone, template: 'out_for_delivery', locale: 'ar', vars: { name: 'S', tn: 'GT', hero: 'A', link: 'x' } }));
      expect(update).toMatchObject({ status: 'FAILED', provider: 'suppressed' });
      expect(update.error).toContain('OPTED_OUT');
      const sms = await notification(t, await n.queue({ channel: 'SMS', to: phone, template: 'delivered', locale: 'ar', vars: { name: 'S', tn: 'GT', brand: 'B', link: 'x' } }));
      expect(sms.provider).toBe('suppressed');
      const otp = await notification(t, await n.queue({ channel: 'SMS', to: phone, template: 'otp_tracking', locale: 'ar', vars: { code: '123456' } }));
      expect(otp.status).toBe('QUEUED');

      // A second STOP is harmless.
      await postWebhook(t, waText(phone, 'stop'));
      expect(await t.db.select().from(s.messageOptOuts).where(eq(s.messageOptOuts.phone, phone))).toHaveLength(1);

      await postWebhook(t, waText(phone, 'START'));
      expect(await t.db.select().from(s.messageOptOuts).where(eq(s.messageOptOuts.phone, phone))).toHaveLength(0);
      const again = await notification(t, await n.queue({ channel: 'WHATSAPP', to: phone, template: 'out_for_delivery', locale: 'ar', vars: { name: 'S', tn: 'GT', hero: 'A', link: 'x' } }));
      expect(again.status).toBe('QUEUED');
    });

    it('accepts the Arabic stop word', async () => {
      const phone = cxPhone();
      await postWebhook(t, waText(phone, 'إيقاف'));
      expect(await messaging(t).isOptedOut(phone)).toBe(true);
    });

    it('lets Ops add and remove an opt-out, and only Ops', async () => {
      const ops = await t.as('support');
      const phone = cxPhone();
      const add = await ops.post(`${API}/messaging/opt-outs`).send({ phone: local(phone), note: 'Asked on the phone' });
      expect(add.status).toBe(201);
      expect(add.body.created).toBe(true);
      expect((await ops.post(`${API}/messaging/opt-outs`).send({ phone: local(phone) })).body.created).toBe(false);
      expect((await ops.post(`${API}/messaging/opt-outs`).send({ phone: '12345' })).body.code).toBe('INVALID_PHONE');

      const list = await (await t.as('ops')).get(`${API}/messaging/opt-outs`).query({ q: phone.slice(-8) });
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
      const audit = await t.db.select().from(s.auditLogs).where(and(eq(s.auditLogs.action, 'messaging.opt_out'), eq(s.auditLogs.entityId, phone)));
      expect(audit).toHaveLength(1);

      const brand = await t.as('brandNile');
      expect((await brand.post(`${API}/messaging/opt-outs`).send({ phone: local(phone) })).status).toBe(403);
      expect((await brand.get(`${API}/messaging/opt-outs`)).status).toBe(403);

      expect((await ops.delete(`${API}/messaging/opt-outs/${list.body.data[0].id}`)).status).toBe(200);
      expect(await messaging(t).isOptedOut(phone)).toBe(false);
    });
  });

  describe('Ops delivery-rate view', () => {
    it('counts sent, delivered, read, failed and fallbacks by channel and template', async () => {
      const ops = await t.as('ops');
      const res = await ops.get(`${API}/messaging/delivery-stats`);
      expect(res.status).toBe(200);
      const wa = res.body.byChannel.find((r: { channel: string }) => r.channel === 'WHATSAPP');
      expect(wa.total).toBeGreaterThanOrEqual(8);
      expect(wa.delivered).toBeGreaterThanOrEqual(2);
      expect(wa.read).toBeGreaterThanOrEqual(1);
      expect(wa.failed).toBeGreaterThanOrEqual(2);
      expect(wa.fallbacks).toBeGreaterThanOrEqual(3);
      expect(wa.suppressed).toBeGreaterThanOrEqual(1);
      const tpl = res.body.byTemplate.find((r: { channel: string; template: string }) => r.channel === 'WHATSAPP' && r.template === 'out_for_delivery');
      expect(tpl.total).toBeGreaterThanOrEqual(5);
      expect(res.body.byDay.length).toBeGreaterThanOrEqual(1);
      expect(res.body.providers).toMatchObject({ whatsapp: 'console', sms: 'console' });
      expect(res.body.fallback).toMatchObject({ enabled: true, afterMinutes: 15 });
      expect(res.body.totals.total).toBe(res.body.byChannel.reduce((a: number, r: { total: number }) => a + r.total, 0));
    });

    it('validates the range and is Ops-only', async () => {
      const ops = await t.as('ops');
      expect((await ops.get(`${API}/messaging/delivery-stats`).query({ from: '2026-13-01' })).status).toBe(400);
      expect((await ops.get(`${API}/messaging/delivery-stats`).query({ from: '2026-12-08', to: '2026-12-01' })).body.code).toBe('INVALID_DATE');
      expect((await ops.get(`${API}/messaging/delivery-stats`).query({ from: '2026-01-01', to: '2026-12-01' })).body.code).toBe('INVALID_DATE');
      expect((await (await t.as('brandNile')).get(`${API}/messaging/delivery-stats`)).status).toBe(403);
      expect((await (await t.as('hero1')).get(`${API}/messaging/delivery-stats`)).status).toBe(403);
    });
  });
});
