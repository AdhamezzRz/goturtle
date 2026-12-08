import request from 'supertest';
import { eq } from 'drizzle-orm';
import { randomInt } from 'node:crypto';
import * as s from '../src/db/schema';
import { SettingsService } from '../src/modules/settings/settings.service';
import { SETTINGS, type GrowthSettings } from '../src/modules/settings/settings.registry';
import type { TestContext } from './helpers';
import type { Agent } from './ops-factories';

export const API = '/api/v1';
export const PUB = `${API}/growth/public`;
export const PASSWORD = 'Signup@2026';

/** 1×1 PNG (real header, so the storage magic-byte check accepts it). */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
export const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');

export const BRAND_DOCS = ['COMMERCIAL_REGISTER', 'TAX_CARD', 'NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK'] as const;
export const HERO_DOCS = ['NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK', 'DRIVING_LICENSE', 'VEHICLE_LICENSE', 'CRIMINAL_RECORD', 'PERSONAL_PHOTO'] as const;

export const localPhone = (prefix = '010') => `${prefix}${String(randomInt(10 ** 8)).padStart(8, '0')}`;
export const e164 = (local: string) => `+2${local}`;
const randomIp = () => `10.${randomInt(250)}.${randomInt(250)}.${1 + randomInt(250)}`;

/**
 * A visitor without an account. Public growth routes are rate limited per IP,
 * so every visitor gets its own address (the app trusts X-Forwarded-For from
 * one proxy hop) and, once it has one, its applicant token.
 */
export function visitor(t: TestContext, ip = randomIp()) {
  const server = t.app.getHttpServer();
  let token: string | null = null;
  const wrap = (r: request.Test) => {
    r.set('X-Forwarded-For', ip);
    if (token) r.set('X-Applicant-Token', token);
    return r;
  };
  return {
    ip,
    setToken: (v: string | null) => { token = v; },
    get: (u: string) => wrap(request(server).get(u)),
    post: (u: string) => wrap(request(server).post(u)),
    patch: (u: string) => wrap(request(server).patch(u)),
  };
}
export type Visitor = ReturnType<typeof visitor>;

/** Resets the Growth settings to their defaults plus a patch (settings live in the shared test database). */
export async function setGrowth(t: TestContext, patch: Partial<GrowthSettings> = {}) {
  await t.app.get(SettingsService).set('growth', { ...SETTINGS.growth.defaults, ...patch }, null);
}

export async function zoneByCode(t: TestContext, code = 'CAI-NASR') {
  const [z] = await t.db.select().from(s.zones).where(eq(s.zones.code, code)).limit(1);
  if (!z) throw new Error(`zone ${code} is not seeded`);
  return z;
}

export async function upload(v: Visitor, flow: 'brand' | 'hero', file: { buffer: Buffer; name: string; type: string } = { buffer: PNG, name: 'scan.png', type: 'image/png' }) {
  const res = await v.post(`${PUB}/uploads?flow=${flow}`).attach('file', file.buffer, { filename: file.name, contentType: file.type });
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.url as string;
}

export async function uploadDocs(v: Visitor, flow: 'brand' | 'hero', types: readonly string[]) {
  const out: Array<{ type: string; url: string }> = [];
  for (const type of types) out.push({ type, url: await upload(v, flow) });
  return out;
}

export async function otpFor(v: Visitor, phone: string, flow: 'brand-signup' | 'hero-signup' | 'hero-login') {
  const res = await v.post(`${PUB}/otp`).send({ phone, flow });
  if (res.status !== 200) throw new Error(`otp failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.devCode as string;
}

/** Everything a brand signup form sends, with fresh phone / e-mail / tax number and uploaded documents. */
export async function brandForm(t: TestContext, v: Visitor, over: Record<string, unknown> = {}) {
  const phone = localPhone('011');
  const n = randomInt(1e9);
  const zone = await zoneByCode(t);
  return {
    businessName: `Lotus Home ${n}`, ownerName: 'Sara Adel', phone, email: `owner${n}@lotus.test`, password: PASSWORD,
    businessType: 'HOME', monthlyOrders: '50_200', pickupAddress: '12 Makram Ebeid, Nasr City', pickupZoneId: zone.id,
    commercialRegNo: `CR-${n}`, taxNumber: String(100_000_000 + (n % 899_999_999)),
    documents: await uploadDocs(v, 'brand', BRAND_DOCS),
    ...over,
  };
}

/** Submits a brand application through the public API; the visitor keeps the applicant session. */
export async function submitBrandApplication(t: TestContext, over: Record<string, unknown> = {}) {
  const v = visitor(t);
  const form = await brandForm(t, v, over);
  const otp = await otpFor(v, form.phone as string, 'brand-signup');
  const res = await v.post(`${PUB}/brand-applications`).send({ ...form, otp });
  if (res.status !== 201) throw new Error(`brand application failed: ${res.status} ${JSON.stringify(res.body)}`);
  v.setToken(res.body.token);
  return { v, form, id: res.body.application.id as string, code: res.body.application.code as string, token: res.body.token as string, application: res.body.application };
}

/** A structurally valid Egyptian national ID (born 1970–1999 in Cairo) that is unlikely to repeat. */
export function nationalIdFor() {
  const two = (n: number) => String(n).padStart(2, '0');
  return `2${two(70 + randomInt(30))}${two(1 + randomInt(12))}${two(1 + randomInt(28))}01${String(randomInt(10 ** 4)).padStart(4, '0')}${randomInt(10)}`;
}

export async function heroForm(t: TestContext, v: Visitor, over: Record<string, unknown> = {}) {
  const zone = await zoneByCode(t);
  return {
    name: `Omar Hamdy ${randomInt(1e6)}`, phone: localPhone('012'), zoneId: zone.id, vehicleType: 'MOTORCYCLE',
    nationalId: nationalIdFor(),
    documents: await uploadDocs(v, 'hero', HERO_DOCS),
    ...over,
  };
}

export async function submitHeroApplication(t: TestContext, over: Record<string, unknown> = {}) {
  const v = visitor(t);
  const form = await heroForm(t, v, over);
  const otp = await otpFor(v, form.phone as string, 'hero-signup');
  const res = await v.post(`${PUB}/hero-applications`).send({ ...form, otp });
  if (res.status !== 201) throw new Error(`hero application failed: ${res.status} ${JSON.stringify(res.body)}`);
  v.setToken(res.body.token);
  return { v, form, id: res.body.application.id as string, code: res.body.application.code as string, token: res.body.token as string, application: res.body.application };
}

/** Ops accepts every current document of an application. */
export async function acceptAllDocuments(staff: Agent, kind: 'brand-applications' | 'hero-applications', id: string) {
  const detail = await staff.get(`${API}/growth/${kind}/${id}`);
  if (detail.status !== 200) throw new Error(`detail failed: ${detail.status} ${JSON.stringify(detail.body)}`);
  for (const d of detail.body.documents as Array<{ id: string; status: string; supersededAt: string | null }>) {
    if (d.supersededAt || d.status === 'ACCEPTED') continue;
    const res = await staff.post(`${API}/growth/${kind}/${id}/documents/${d.id}/review`).send({ status: 'ACCEPTED' });
    if (res.status !== 200) throw new Error(`review failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
}

/** Replaces the training content with `modules` modules and `questions` questions whose right answer is option 1. */
export async function trainingContent(t: TestContext, modules = 2, questions = 4) {
  await t.db.update(s.trainingModules).set({ isActive: false });
  await t.db.update(s.trainingQuestions).set({ isActive: false });
  const moduleIds: string[] = [];
  for (let i = 0; i < modules; i++) {
    const [m] = await t.db
      .insert(s.trainingModules)
      .values({ titleAr: `درس ${i + 1}`, titleEn: `Lesson ${i + 1}`, bodyAr: 'محتوى الدرس', bodyEn: 'Lesson content', sortOrder: i, isActive: true })
      .$returningId();
    moduleIds.push(m.id);
  }
  const questionIds: string[] = [];
  for (let i = 0; i < questions; i++) {
    const [q] = await t.db
      .insert(s.trainingQuestions)
      .values({
        moduleId: moduleIds[i % Math.max(1, moduleIds.length)] ?? null, textAr: `سؤال ${i + 1}`, textEn: `Question ${i + 1}`,
        options: [{ ar: 'غلط', en: 'Wrong' }, { ar: 'صح', en: 'Right' }, { ar: 'غلط برضه', en: 'Also wrong' }], correctIndex: 1, sortOrder: i, isActive: true,
      })
      .$returningId();
    questionIds.push(q.id);
  }
  return { moduleIds, questionIds };
}

type Learner = { get: (u: string) => request.Test; post: (u: string) => request.Test };

/** Reads every module, then takes the quiz answering `answer` to every question (1 = right). */
export async function takeQuiz(learner: Learner, base: string, answer = 1) {
  const overview = await learner.get(base);
  if (overview.status !== 200) throw new Error(`training overview failed: ${overview.status} ${JSON.stringify(overview.body)}`);
  for (const m of overview.body.modules as Array<{ id: string }>) await learner.post(`${base}/modules/${m.id}/complete`).send({});
  const start = await learner.post(`${base}/attempts`).send({});
  if (start.status !== 201) throw new Error(`start attempt failed: ${start.status} ${JSON.stringify(start.body)}`);
  const res = await learner.post(`${base}/attempts/${start.body.attemptId}/submit`).send({ answers: (start.body.questions as unknown[]).map(() => answer) });
  if (res.status !== 200) throw new Error(`submit attempt failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { attemptId: string; scorePct: number; passed: boolean; correctCount: number; totalCount: number };
}

export async function auditOf(t: TestContext, entityId: string) {
  return t.db.select().from(s.auditLogs).where(eq(s.auditLogs.entityId, entityId));
}
