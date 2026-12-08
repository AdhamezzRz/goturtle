import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import webpush from 'web-push';
import { and, desc, eq } from 'drizzle-orm';
import { generateTrackingNumber } from '@goturtle/shared';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/main';
import { DB } from '../src/core/database.module';
import type { Db } from '../src/db/client';
import * as s from '../src/db/schema';
import { PUSH_SENDER, type PushSender, type PushTarget } from '../src/modules/push/push.service';
import { SettingsService } from '../src/modules/settings/settings.service';
import { ACCOUNTS, type TestContext } from './helpers';
import { bearer, tokenFor, type Agent } from './ops-factories';
import { createHero, eventually, zoneByCode } from './workforce-factories';

const API = '/api/v1';

class StubSender implements PushSender {
  readonly sent: Array<{ endpoint: string; payload: { title: string; body: string; url: string }; urgency: string }> = [];
  async send(target: PushTarget, payload: string, opts: { ttlSeconds: number; urgency: 'normal' | 'high'; topic?: string }) {
    this.sent.push({ endpoint: target.endpoint, payload: JSON.parse(payload), urgency: opts.urgency });
    return { statusCode: 201 };
  }
}
const keys = () => ({ p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' });

describe('Hero safety: SOS & incidents (e2e)', () => {
  let app: NestExpressApplication;
  let db: Db;
  let t: TestContext;
  const stub = new StubSender();
  const env = { ...process.env };
  const staff: Record<'admin' | 'ops' | 'dispatcher' | 'hub' | 'finance' | 'support' | 'brandNile', Agent> = {} as never;
  const staffIds: Record<string, string> = {};
  let heroA: Agent;
  let heroB: Agent;
  let heroAId: string;
  let heroAUserId: string;
  let heroACode: string;
  let heroAPhone: string;
  let orderA: { id: string; trackingNumber: string };
  let orderB: { id: string };
  const opsEndpoint = `https://fcm.googleapis.com/fcm/send/ops-${Math.random().toString(36).slice(2)}`;
  const ALERT_PHONE = '+201099998877';

  const as = async (who: keyof typeof staff) => {
    const [u] = await db.select({ id: s.users.id, role: s.users.role }).from(s.users).where(eq(s.users.phone, ACCOUNTS[who].identifier));
    staffIds[who] = u.id;
    staff[who] = bearer(t, await tokenFor(t, u.id, u.role));
  };

  const insertOrder = async (courierId: string) => {
    const [brand] = await db.select({ id: s.brands.id }).from(s.brands).limit(1);
    const zone = await zoneByCode(t, 'CAI-NASR');
    const trackingNumber = generateTrackingNumber();
    const [customer] = await db.insert(s.customers).values({ phone: `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, name: 'Safety Test' }).$returningId();
    const [row] = await db
      .insert(s.orders)
      .values({
        trackingNumber, brandId: brand.id, customerId: customer.id, status: 'OUT_FOR_DELIVERY', recipientName: 'Safety Test', recipientPhone: '+201066660000', addressLine: '5 Makram Ebeid, Nasr City',
        zoneId: zone.id, courierId, paymentMethod: 'COD', codAmountCents: 50_000, collectCents: 50_000,
      })
      .$returningId();
    return { id: row.id, trackingNumber };
  };

  beforeAll(async () => {
    const vapid = webpush.generateVAPIDKeys();
    process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
    process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PUSH_SENDER).useValue(stub).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false, logger: ['error'] });
    configureApp(app);
    await app.init();
    db = app.get<Db>(DB);
    t = { app, db, http: () => request(app.getHttpServer()) } as unknown as TestContext;
    for (const who of ['admin', 'ops', 'dispatcher', 'hub', 'finance', 'support', 'brandNile'] as const) await as(who);

    const a = await createHero(t, { hubCode: 'HUB-NSR' });
    const b = await createHero(t, { hubCode: 'HUB-NSR' });
    heroAId = a.id;
    heroAUserId = a.userId;
    heroACode = a.code;
    heroAPhone = a.phone;
    heroA = bearer(t, await tokenFor(t, a.userId, 'COURIER'));
    heroB = bearer(t, await tokenFor(t, b.userId, 'COURIER'));
    orderA = await insertOrder(a.id);
    orderB = await insertOrder(b.id);

    expect((await staff.ops.post(`${API}/push/subscribe`).send({ endpoint: opsEndpoint, keys: keys() })).status).toBe(200);
    const set = await staff.admin.put(`${API}/settings/safety`).send({ value: { sosAlertPhone: '01099998877', opsEmergencyPhone: '0225550000' } });
    expect(set.status).toBe(200);
  });

  afterAll(async () => {
    await app.get(SettingsService).set('safety', { sosAlertPhone: '', opsEmergencyPhone: '' }, null);
    process.env = { ...env };
    await app.close();
  });

  let sosId: string;
  let reportId: string;

  it('gives the hero the numbers for the SOS screen', async () => {
    const res = await heroA.get(`${API}/hero/incidents/contacts`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ opsPhone: '0225550000', hubPhone: expect.anything(), policeNumber: '122', ambulanceNumber: '123', locationIntervalSeconds: 15 });
  });

  it('sends an SOS: stored with the position, alerts on-duty ops by in-app, push (high) and SMS', async () => {
    const res = await heroA.post(`${API}/hero/incidents`).send({ type: 'SOS', lat: 30.0566, lng: 31.3372, accuracyM: 12 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'SOS', status: 'OPEN', priority: 'URGENT', reused: false });
    expect(res.body.code).toMatch(/^IN-\d{6}$/);
    sosId = res.body.id;

    const [row] = await db.select().from(s.heroIncidents).where(eq(s.heroIncidents.id, sosId));
    expect(row).toMatchObject({ courierId: heroAId, lat: 30.0566, lng: 31.3372, lastLat: 30.0566, ticketId: null });
    expect(row.hubId).toBeTruthy();
    const positions = await db.select().from(s.heroIncidentPositions).where(eq(s.heroIncidentPositions.incidentId, sosId));
    expect(positions).toHaveLength(1);

    const inApp = await eventually(async () => {
      const [n] = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, staffIds.ops), eq(s.notifications.template, 'incident_sos'))).orderBy(desc(s.notifications.createdAt)).limit(1);
      return n;
    });
    expect(inApp.title).toContain('🚨 SOS');
    expect(inApp.title).toContain(heroACode);
    expect(inApp.data).toMatchObject({ incidentId: sosId, link: `/ops/incidents/${sosId}` });
    // Hub-bound staff of another role without tracking (hub operator) is not alerted.
    expect(await db.select().from(s.notifications).where(and(eq(s.notifications.userId, staffIds.hub), eq(s.notifications.template, 'incident_sos')))).toHaveLength(0);
    // Support and dispatch are.
    await eventually(async () => (await db.select().from(s.notifications).where(and(eq(s.notifications.userId, staffIds.support), eq(s.notifications.template, 'incident_sos')))).length > 0);

    const push = await eventually(async () => stub.sent.find((x) => x.endpoint === opsEndpoint && x.payload.title.includes('SOS')));
    expect(push.urgency).toBe('high');
    expect(push.payload.url).toBe(`/ops/incidents/${sosId}`);

    const sms = await eventually(async () => {
      const [n] = await db.select().from(s.notifications).where(and(eq(s.notifications.recipient, ALERT_PHONE), eq(s.notifications.template, 'incident_sos_sms'))).limit(1);
      return n;
    });
    expect(sms.channel).toBe('SMS');
    expect(sms.body).toContain(heroACode);
    expect(sms.body).toContain('maps.google.com/?q=30.056600,31.337200');

    // The control tower sees the hero where the SOS was sent.
    const [c] = await db.select({ lastLat: s.couriers.lastLat }).from(s.couriers).where(eq(s.couriers.id, heroAId));
    expect(c.lastLat).toBeCloseTo(30.0566, 4);
  });

  it('a second SOS while one is open returns the same incident (double tap / retry)', async () => {
    const res = await heroA.post(`${API}/hero/incidents`).send({ type: 'SOS' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id: sosId, reused: true });
    expect(await db.select().from(s.heroIncidents).where(and(eq(s.heroIncidents.courierId, heroAId), eq(s.heroIncidents.type, 'SOS')))).toHaveLength(1);
  });

  it('streams the position while the SOS is open, rate-limited per incident', async () => {
    // The first point was stored with the SOS a moment ago → too soon.
    const tooSoon = await heroA.post(`${API}/hero/incidents/${sosId}/location`).send({ lat: 30.057, lng: 31.338 });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.code).toBe('LOCATION_TOO_FREQUENT');

    await db.update(s.heroIncidents).set({ lastPositionAt: new Date(Date.now() - 20_000) }).where(eq(s.heroIncidents.id, sosId));
    const ok = await heroA.post(`${API}/hero/incidents/${sosId}/location`).send({ lat: 30.058, lng: 31.339, accuracyM: 8, battery: 41 });
    expect(ok.status).toBe(200);
    expect(ok.body.stored).toBe(true);
    const [row] = await db.select().from(s.heroIncidents).where(eq(s.heroIncidents.id, sosId));
    expect(row).toMatchObject({ lastLat: 30.058, lastLng: 31.339, lastAccuracyM: 8 });
    expect(await db.select().from(s.heroIncidentPositions).where(eq(s.heroIncidentPositions.incidentId, sosId))).toHaveLength(2);

    // Validation and ownership.
    expect((await heroA.post(`${API}/hero/incidents/${sosId}/location`).send({ lat: 200, lng: 31 })).status).toBe(400);
    expect((await heroB.post(`${API}/hero/incidents/${sosId}/location`).send({ lat: 30.05, lng: 31.33 })).status).toBe(404);
  });

  it('reports a damaged parcel on my stop: validates the order, opens a support ticket, idempotent by clientRef', async () => {
    const notMine = await heroA.post(`${API}/hero/incidents`).send({ type: 'PARCEL_DAMAGED', orderId: orderB.id, note: 'Box crushed' });
    expect(notMine.status).toBe(400);
    expect(notMine.body.code).toBe('INVALID_ORDER');
    expect((await heroA.post(`${API}/hero/incidents`).send({ type: 'PARCEL_DAMAGED', orderId: 'nope' })).body.code).toBe('INVALID_ORDER');
    expect((await heroA.post(`${API}/hero/incidents`).send({ type: 'OTHER' })).body.code).toBe('NOTE_REQUIRED');
    expect((await heroA.post(`${API}/hero/incidents`).send({ type: 'FIRE' })).status).toBe(400);
    expect((await heroA.post(`${API}/hero/incidents`).send({ type: 'PARCEL_DAMAGED', photoUrl: 'https://evil.example/x.jpg' })).status).toBe(400);

    const body = { type: 'PARCEL_DAMAGED', orderId: orderA.id, note: 'Box crushed by the rain', photoUrl: '/api/v1/files/ticket_attachment/2026-12/abc.jpg', clientRef: 'rep-0001-abcdef', lat: 30.06, lng: 31.34 };
    const res = await heroA.post(`${API}/hero/incidents`).send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'PARCEL_DAMAGED', status: 'OPEN', priority: 'MEDIUM', reused: false, order: { id: orderA.id, trackingNumber: orderA.trackingNumber } });
    reportId = res.body.id;

    const again = await heroA.post(`${API}/hero/incidents`).send(body);
    expect(again.body).toMatchObject({ id: reportId, reused: true });

    const [row] = await db.select().from(s.heroIncidents).where(eq(s.heroIncidents.id, reportId));
    expect(row.ticketId).toBeTruthy();
    const [ticket] = await db.select().from(s.tickets).where(eq(s.tickets.id, row.ticketId!));
    expect(ticket).toMatchObject({ category: 'DAMAGED', priority: 'MEDIUM', status: 'OPEN', orderId: orderA.id, brandId: null, openedByType: 'COURIER', openedById: heroAUserId, contactPhone: heroAPhone });
    const msgs = await db.select().from(s.ticketMessages).where(eq(s.ticketMessages.ticketId, ticket.id));
    expect(msgs.find((m) => !m.isInternal)).toMatchObject({ body: 'Box crushed by the rain', attachments: ['/api/v1/files/ticket_attachment/2026-12/abc.jpg'] });

    const inApp = await eventually(async () => {
      const [n] = await db.select().from(s.notifications).where(and(eq(s.notifications.userId, staffIds.ops), eq(s.notifications.template, 'incident_reported'))).limit(1);
      return n;
    });
    expect(inApp.title).toContain('Parcel damaged');
    expect(inApp.body).toContain(orderA.trackingNumber);
  });

  it('lists only my own reports, active first', async () => {
    const mine = await heroA.get(`${API}/hero/incidents`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([sosId, reportId]));
    expect(mine.body.data[0]).not.toHaveProperty('acknowledgedById');
    const other = await heroB.get(`${API}/hero/incidents`);
    expect(other.body.data).toHaveLength(0);
  });

  it('ops list: active SOS first, filters, live poll and detail with phone, positions and order', async () => {
    const list = await staff.dispatcher.get(`${API}/incidents?status=active&pageSize=50`);
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toMatchObject({ type: 'SOS', status: 'OPEN' });
    expect(list.body.data.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([sosId, reportId]));
    expect(list.body.data[0].hero).toMatchObject({ code: expect.any(String), phone: expect.stringMatching(/^\+20/) });

    const typed = await staff.ops.get(`${API}/incidents?type=PARCEL_DAMAGED&courierId=${heroAId}`);
    expect(typed.body.data.map((x: { id: string }) => x.id)).toEqual([reportId]);
    expect((await staff.ops.get(`${API}/incidents?status=resolved&courierId=${heroAId}`)).body.data).toHaveLength(0);
    expect((await staff.ops.get(`${API}/incidents?q=${heroACode}`)).body.meta.total).toBeGreaterThanOrEqual(2);
    expect((await staff.ops.get(`${API}/incidents?status=nope`)).status).toBe(400);

    const live = await staff.support.get(`${API}/incidents/live`);
    expect(live.status).toBe(200);
    expect(live.body.sos.map((x: { id: string }) => x.id)).toContain(sosId);
    expect(live.body.open).toBeGreaterThanOrEqual(2);

    const detail = await staff.ops.get(`${API}/incidents/${sosId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.hero).toMatchObject({ id: heroAId, phone: heroAPhone, code: heroACode });
    expect(detail.body.positions).toHaveLength(2);
    expect(detail.body.positions[1]).toMatchObject({ lat: 30.058, lng: 31.339, battery: 41 });
    expect(detail.body.hub).toMatchObject({ name: expect.any(String) });
    const reportDetail = await staff.ops.get(`${API}/incidents/${reportId}`);
    expect(reportDetail.body.order).toMatchObject({ id: orderA.id, trackingNumber: orderA.trackingNumber, addressLine: expect.any(String) });
    expect(reportDetail.body.ticket).toMatchObject({ code: expect.stringMatching(/^TK-/) });
    expect((await staff.ops.get(`${API}/incidents/nope`)).status).toBe(404);
  });

  it('acknowledge: OPEN → ACKNOWLEDGED once, the hero is told', async () => {
    const res = await staff.ops.post(`${API}/incidents/${sosId}/acknowledge`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ACKNOWLEDGED', acknowledgedBy: { id: staffIds.ops } });
    const twice = await staff.dispatcher.post(`${API}/incidents/${sosId}/acknowledge`);
    expect(twice.status).toBe(409);
    expect(twice.body.code).toBe('INCIDENT_NOT_OPEN');
    await eventually(async () => (await db.select().from(s.notifications).where(and(eq(s.notifications.userId, heroAUserId), eq(s.notifications.template, 'incident_acknowledged')))).length > 0);
    const mine = await heroA.get(`${API}/hero/incidents`);
    expect(mine.body.data.find((x: { id: string }) => x.id === sosId).status).toBe('ACKNOWLEDGED');
    // Positions are still accepted while acknowledged.
    await db.update(s.heroIncidents).set({ lastPositionAt: new Date(Date.now() - 20_000) }).where(eq(s.heroIncidents.id, sosId));
    expect((await heroA.post(`${API}/hero/incidents/${sosId}/location`).send({ lat: 30.059, lng: 31.34 })).status).toBe(200);
  });

  it('resolve: needs a note, closes the incident and its support ticket, shows the note to the hero', async () => {
    expect((await staff.support.post(`${API}/incidents/${reportId}/resolve`).send({})).status).toBe(400);
    const res = await staff.support.post(`${API}/incidents/${reportId}/resolve`).send({ note: 'Brand informed, parcel returned to hub' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'RESOLVED', resolutionNote: 'Brand informed, parcel returned to hub', resolvedBy: { id: staffIds.support } });
    expect(res.body.acknowledgedAt).toBeTruthy();
    const [ticket] = await db.select().from(s.tickets).where(eq(s.tickets.id, res.body.ticket.id));
    expect(ticket.status).toBe('RESOLVED');
    const again = await staff.support.post(`${API}/incidents/${reportId}/resolve`).send({ note: 'again' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('INCIDENT_CLOSED');
    const mine = await heroA.get(`${API}/hero/incidents`);
    expect(mine.body.data.find((x: { id: string }) => x.id === reportId)).toMatchObject({ status: 'RESOLVED', resolutionNote: 'Brand informed, parcel returned to hub' });
    // The hero cannot cancel what Ops resolved.
    expect((await heroA.post(`${API}/hero/incidents/${reportId}/cancel`)).status).toBe(409);
  });

  it("I'm safe: the hero cancels the SOS, positions stop, ops are told and the banner clears", async () => {
    expect((await heroB.post(`${API}/hero/incidents/${sosId}/cancel`)).status).toBe(404);
    const res = await heroA.post(`${API}/hero/incidents/${sosId}/cancel`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('CANCELLED');
    expect(res.body.cancelledAt).toBeTruthy();
    expect((await heroA.post(`${API}/hero/incidents/${sosId}/cancel`)).status).toBe(200); // idempotent
    await db.update(s.heroIncidents).set({ lastPositionAt: new Date(Date.now() - 20_000) }).where(eq(s.heroIncidents.id, sosId));
    const after = await heroA.post(`${API}/hero/incidents/${sosId}/location`).send({ lat: 30.05, lng: 31.33 });
    expect(after.status).toBe(409);
    expect(after.body.code).toBe('INCIDENT_CLOSED');
    await eventually(async () => (await db.select().from(s.notifications).where(and(eq(s.notifications.userId, staffIds.ops), eq(s.notifications.template, 'incident_cancelled')))).length > 0);
    const live = await staff.ops.get(`${API}/incidents/live`);
    expect(live.body.sos.map((x: { id: string }) => x.id)).not.toContain(sosId);
    expect((await staff.ops.post(`${API}/incidents/${sosId}/resolve`).send({ note: 'late' })).status).toBe(409);
    const resolved = await staff.ops.get(`${API}/incidents?status=resolved&courierId=${heroAId}`);
    expect(resolved.body.data.map((x: { id: string }) => x.id).sort()).toEqual([sosId, reportId].sort());
    // A new SOS after "I'm safe" is a new incident.
    const next = await heroA.post(`${API}/hero/incidents`).send({ type: 'SOS' });
    expect(next.body.reused).toBe(false);
    expect(next.body.id).not.toBe(sosId);
    await heroA.post(`${API}/hero/incidents/${next.body.id}/cancel`);
  });

  it('permissions: only staff with live tracking see/act; heroes only on their own routes', async () => {
    for (const who of ['hub', 'finance', 'brandNile'] as const) {
      expect((await staff[who].get(`${API}/incidents`)).status).toBe(403);
      expect((await staff[who].post(`${API}/incidents/${sosId}/acknowledge`)).status).toBe(403);
    }
    expect((await heroA.get(`${API}/incidents`)).status).toBe(403);
    expect((await heroA.get(`${API}/incidents/live`)).status).toBe(403);
    expect((await staff.ops.get(`${API}/hero/incidents`)).status).toBe(403);
    expect((await staff.ops.post(`${API}/hero/incidents`).send({ type: 'SOS' })).status).toBe(403);
    expect((await t.http().post(`${API}/hero/incidents`).send({ type: 'SOS' })).status).toBe(401);
    expect((await staff.admin.get(`${API}/incidents`)).status).toBe(200);
  });

  it('audits every state change', async () => {
    const rows = await db.select({ action: s.auditLogs.action, actorType: s.auditLogs.actorType }).from(s.auditLogs).where(eq(s.auditLogs.entityId, sosId));
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['incident.sos', 'incident.acknowledge', 'incident.cancel']));
    const report = await db.select({ action: s.auditLogs.action }).from(s.auditLogs).where(eq(s.auditLogs.entityId, reportId));
    expect(report.map((r) => r.action)).toEqual(expect.arrayContaining(['incident.report', 'incident.resolve']));
  });
});
