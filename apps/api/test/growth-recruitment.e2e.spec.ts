import { and, eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import type { TestContext } from './helpers';
import { bootTestApp, type Agent } from './ops-factories';
import {
  API, HERO_DOCS, PUB, acceptAllDocuments, auditOf, e164, heroForm, otpFor, setGrowth, submitHeroApplication, takeQuiz, trainingContent, upload, uploadDocs,
  visitor, zoneByCode,
} from './growth-factories';

const BOARD = `${API}/growth/hero-applications`;

describe('Growth — hero recruitment and training', () => {
  let t: TestContext;
  let ops: Agent;
  let dispatcher: Agent;

  beforeAll(async () => {
    t = await bootTestApp();
    await setGrowth(t);
    await trainingContent(t, 2, 4);
    ops = await t.as('ops');
    dispatcher = await t.as('dispatcher');
  });
  afterAll(async () => {
    await setGrowth(t);
    await t.close();
  });

  describe('public /join form', () => {
    it('creates an application in APPLIED with its documents and notifies Ops', async () => {
      const a = await submitHeroApplication(t);
      expect(a.code).toMatch(/^HA-\d{6}$/);
      expect(a.application).toMatchObject({ stage: 'APPLIED', missingDocuments: [], canUpload: true, training: { required: true, passed: false } });
      expect(a.application.documents).toHaveLength(HERO_DOCS.length);
      // Not a hero yet.
      expect(await t.db.select().from(s.users).where(eq(s.users.phone, e164(a.form.phone as string)))).toHaveLength(0);
      const sms = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'application_received')));
      expect(sms).toHaveLength(1);
      const opsUser = (await t.login('ops')).user;
      const bell = await t.db.select().from(s.notifications).where(and(eq(s.notifications.userId, opsUser.id), eq(s.notifications.template, 'hero_application_new')));
      expect(bell.some((n) => `${n.title} ${n.body}`.includes(a.code))).toBe(true);
      expect((await auditOf(t, a.id)).map((l) => l.action)).toContain('hero_application.submit');
    });

    it('asks for licences only from heroes with an engine', async () => {
      const v = visitor(t);
      const onFoot = HERO_DOCS.filter((d) => d !== 'DRIVING_LICENSE' && d !== 'VEHICLE_LICENSE');
      const form = await heroForm(t, v, { vehicleType: 'BICYCLE', documents: await uploadDocs(v, 'hero', onFoot) });
      const otp = await otpFor(v, form.phone as string, 'hero-signup');
      const ok = await v.post(`${PUB}/hero-applications`).send({ ...form, otp });
      expect(ok.status).toBe(201);
      expect(ok.body.application.requiredDocuments).toEqual(onFoot);

      const v2 = visitor(t);
      const moto = await heroForm(t, v2, { documents: await uploadDocs(v2, 'hero', onFoot) });
      const otp2 = await otpFor(v2, moto.phone as string, 'hero-signup');
      const missing = await v2.post(`${PUB}/hero-applications`).send({ ...moto, otp: otp2 });
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('MISSING_DOCUMENTS');
      expect(missing.body.details?.missing ?? missing.body.missing).toEqual(expect.arrayContaining(['DRIVING_LICENSE', 'VEHICLE_LICENSE']));
    });

    it('validates the phone code, national ID, area, duplicates, and can be closed', async () => {
      const v = visitor(t);
      const form = await heroForm(t, v);
      expect((await v.post(`${PUB}/hero-applications`).send({ ...form, otp: '000000' })).status).toBeGreaterThanOrEqual(400);
      const badId = await heroForm(t, v, { nationalId: '29913451234567' });
      const otpBad = await otpFor(v, badId.phone as string, 'hero-signup');
      expect((await v.post(`${PUB}/hero-applications`).send({ ...badId, otp: otpBad })).body.code).toBe('INVALID_NATIONAL_ID');
      const noZone = await heroForm(t, v, { zoneId: 'nozone' });
      const otpZone = await otpFor(v, noZone.phone as string, 'hero-signup');
      expect((await v.post(`${PUB}/hero-applications`).send({ ...noZone, otp: otpZone })).body.code).toBe('INVALID_ZONE');

      // One open application per phone; an existing hero must sign in instead.
      const a = await submitHeroApplication(t);
      expect((await visitor(t).post(`${PUB}/otp`).send({ phone: a.form.phone, flow: 'hero-signup' })).body.code).toBe('APPLICATION_EXISTS');
      expect((await visitor(t).post(`${PUB}/otp`).send({ phone: '01200000001', flow: 'hero-signup' })).body.code).toBe('PHONE_TAKEN');
      const v3 = visitor(t);
      const sameId = await heroForm(t, v3, { nationalId: a.form.nationalId });
      const otpSame = await otpFor(v3, sameId.phone as string, 'hero-signup');
      expect((await v3.post(`${PUB}/hero-applications`).send({ ...sameId, otp: otpSame })).body.code).toBe('APPLICATION_EXISTS');

      await setGrowth(t, { recruitmentEnabled: false });
      expect((await visitor(t).post(`${PUB}/otp`).send({ phone: '01234567890', flow: 'hero-signup' })).body.code).toBe('RECRUITMENT_CLOSED');
      await setGrowth(t);
    });

    it('signs the applicant in with an SMS code, only for a phone that applied', async () => {
      const a = await submitHeroApplication(t);
      const v = visitor(t);
      expect((await v.post(`${PUB}/otp`).send({ phone: '01098765000', flow: 'hero-login' })).body.code).toBe('APPLICATION_NOT_FOUND');
      const code = await otpFor(v, a.form.phone as string, 'hero-login');
      expect((await v.post(`${PUB}/hero-applications/login`).send({ phone: a.form.phone, otp: '000000' })).status).toBeGreaterThanOrEqual(400);
      const ok = await v.post(`${PUB}/hero-applications/login`).send({ phone: a.form.phone, otp: code });
      expect(ok.status).toBe(200);
      v.setToken(ok.body.token);
      expect((await v.get(`${PUB}/hero-applications/me`)).body.id).toBe(a.id);
      // A hero applicant session is not a brand one.
      expect((await v.get(`${PUB}/brand-applications/me`)).status).toBe(401);
    });
  });

  describe('Ops pipeline', () => {
    it('is for staff: dispatchers look, managers decide; brands and heroes are refused', async () => {
      const a = await submitHeroApplication(t);
      expect((await t.http().get(`${BOARD}/board`)).status).toBe(401);
      expect((await (await t.as('brandNile')).get(`${BOARD}/board`)).status).toBe(403);
      expect((await (await t.as('hero1')).get(`${BOARD}/${a.id}`)).status).toBe(403);
      expect((await dispatcher.get(`${BOARD}/${a.id}`)).status).toBe(200);
      expect((await dispatcher.post(`${BOARD}/${a.id}/stage`).send({ stage: 'DOCS_CHECKED' })).status).toBe(403);
      expect((await dispatcher.post(`${BOARD}/${a.id}/activate`).send({ employmentType: 'FREELANCE' })).status).toBe(403);
      expect((await dispatcher.post(`${API}/growth/training/modules`).send({ titleAr: 'درس', titleEn: 'Lesson', bodyAr: 'نص الدرس', bodyEn: 'Lesson body' })).status).toBe(403);
    });

    it('shows a board with a card per applicant and totals per stage', async () => {
      const a = await submitHeroApplication(t);
      const board = await ops.get(`${BOARD}/board?q=${encodeURIComponent(a.form.name as string)}`);
      expect(board.status).toBe(200);
      expect(board.body.columns.map((c: any) => c.stage)).toEqual(['APPLIED', 'DOCS_CHECKED', 'INTERVIEW', 'TRAINING']);
      const applied = board.body.columns[0];
      expect(applied.cards).toHaveLength(1);
      expect(applied.cards[0]).toMatchObject({ id: a.id, code: a.code, documents: { required: 6, accepted: 0, missing: 0 }, training: { passed: false, attemptsCount: 0 } });
      expect(applied.count).toBeGreaterThanOrEqual(1);
      const list = await ops.get(`${BOARD}?stage=APPLIED&q=${a.code}`);
      expect(list.body.data.map((r: any) => r.id)).toEqual([a.id]);
      expect((await ops.get(`${BOARD}/hubs`)).body.length).toBeGreaterThan(0);
    });

    it('applied → documents checked → interview → training → activated creates the hero through the couriers service', async () => {
      const a = await submitHeroApplication(t);
      const base = `${BOARD}/${a.id}`;

      // Documents first.
      const early = await ops.post(`${base}/stage`).send({ stage: 'DOCS_CHECKED' });
      expect(early.status).toBe(422);
      expect(early.body.code).toBe('DOCUMENTS_NOT_ACCEPTED');
      const detail = await ops.get(base);
      const photo = detail.body.documents.find((d: any) => d.type === 'PERSONAL_PHOTO');
      const rejected = await ops.post(`${base}/documents/${photo.id}/review`).send({ status: 'REJECTED', note: 'Face is not visible' });
      expect(rejected.body.documentState.rejected).toEqual(['PERSONAL_PHOTO']);
      const me = await a.v.get(`${PUB}/hero-applications/me`);
      expect(me.body.rejectedDocuments).toEqual(['PERSONAL_PHOTO']);
      expect(me.body.documents.find((d: any) => d.type === 'PERSONAL_PHOTO').reviewNote).toBe('Face is not visible');
      const url = await upload(a.v, 'hero');
      const replaced = await a.v.post(`${PUB}/hero-applications/me/documents`).send({ type: 'PERSONAL_PHOTO', url });
      expect(replaced.status).toBe(200);
      expect(replaced.body.rejectedDocuments).toEqual([]);
      await acceptAllDocuments(ops, 'hero-applications', a.id);

      expect((await ops.post(`${base}/stage`).send({ stage: 'DOCS_CHECKED', note: 'All papers fine' })).body.stage).toBe('DOCS_CHECKED');
      expect((await ops.post(`${base}/stage`).send({ stage: 'DOCS_CHECKED' })).body.code).toBe('SAME_STAGE');
      expect((await ops.post(`${base}/stage`).send({ stage: 'ACTIVATED' })).status).toBe(400);
      const interviewAt = new Date(Date.now() + 86_400_000).toISOString();
      const interview = await ops.post(`${base}/stage`).send({ stage: 'INTERVIEW', interviewAt, note: 'Tomorrow 11:00 at Nasr City hub' });
      expect(interview.body).toMatchObject({ stage: 'INTERVIEW' });
      expect(new Date(interview.body.interviewAt).toISOString()).toBe(interviewAt);
      await ops.post(`${base}/notes`).send({ body: 'Polite, knows the area well' });
      expect((await ops.post(`${base}/stage`).send({ stage: 'TRAINING' })).body.stage).toBe('TRAINING');
      const updates = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'application_update')));
      expect(updates.length).toBe(3);
      expect(updates.some((n) => n.body.includes('Tomorrow 11:00'))).toBe(true);
      // The applicant never sees internal notes.
      expect(JSON.stringify((await a.v.get(`${PUB}/hero-applications/me`)).body)).not.toContain('Polite');

      // Training is required (default setting): no activation before the quiz is passed.
      const notTrained = await ops.post(`${base}/activate`).send({ employmentType: 'FREELANCE' });
      expect(notTrained.status).toBe(422);
      expect(notTrained.body.code).toBe('TRAINING_NOT_PASSED');
      expect((await ops.get(base)).body.canActivate).toBe(false);

      const learnerBase = `${PUB}/hero-applications/me/training`;
      const failed = await takeQuiz(a.v, learnerBase, 0);
      expect(failed).toMatchObject({ passed: false, scorePct: 0 });
      const passed = await takeQuiz(a.v, learnerBase, 1);
      expect(passed).toMatchObject({ passed: true, scorePct: 100 });
      const afterQuiz = await ops.get(base);
      expect(afterQuiz.body.training).toMatchObject({ passed: true, bestScorePct: 100, attemptsCount: 2, required: true });
      expect(afterQuiz.body.canActivate).toBe(true);

      expect((await ops.post(`${base}/activate`).send({ employmentType: 'SHIFT', hourlyRateCents: 0 })).status).toBeGreaterThanOrEqual(400);
      expect((await ops.get(base)).body.stage).toBe('TRAINING');
      const res = await ops.post(`${base}/activate`).send({ employmentType: 'FREELANCE' });
      expect(res.status).toBe(200);
      expect(res.body.application).toMatchObject({ stage: 'ACTIVATED', courierId: res.body.courier.id });
      const [courier] = await t.db.select().from(s.couriers).where(eq(s.couriers.id, res.body.courier.id));
      expect(courier).toMatchObject({ status: 'ACTIVE', employmentType: 'FREELANCE', vehicleType: 'MOTORCYCLE', nationalId: a.form.nationalId });
      const zone = await zoneByCode(t);
      const courierZones = await t.db.select().from(s.courierZones).where(eq(s.courierZones.courierId, courier.id));
      expect(courierZones.map((z) => z.zoneId)).toEqual([zone.id]);
      const docs = await t.db.select().from(s.courierDocuments).where(eq(s.courierDocuments.courierId, courier.id));
      expect(docs).toHaveLength(HERO_DOCS.length);
      expect(docs.every((d) => d.status === 'APPROVED')).toBe(true);
      // Quiz attempts follow the hero.
      const attempts = await t.db.select().from(s.trainingAttempts).where(eq(s.trainingAttempts.courierId, courier.id));
      expect(attempts).toHaveLength(2);

      // The new hero signs in to the hero app with the temporary password.
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: a.form.phone, password: res.body.temporaryPassword });
      expect(login.status).toBe(200);
      expect(login.body.user.role).toBe('COURIER');

      expect((await ops.post(`${base}/activate`).send({ employmentType: 'FREELANCE' })).status).toBe(409);
      expect((await ops.post(`${base}/reject`).send({ reason: 'too late for this' })).status).toBe(409);
      expect((await auditOf(t, a.id)).map((l) => l.action)).toEqual(expect.arrayContaining(['hero_application.stage', 'hero_application.document_review', 'hero_application.note', 'hero_application.activate']));
    });

    it('activates without the quiz when training is not required', async () => {
      await setGrowth(t, { trainingRequired: false });
      const a = await submitHeroApplication(t);
      await acceptAllDocuments(ops, 'hero-applications', a.id);
      const res = await ops.post(`${BOARD}/${a.id}/activate`).send({ employmentType: 'FREELANCE' });
      expect(res.status).toBe(200);
      await setGrowth(t);
    });

    it('reject closes the application and tells the applicant why', async () => {
      const a = await submitHeroApplication(t);
      const base = `${BOARD}/${a.id}`;
      expect((await ops.post(`${base}/reject`).send({ reason: 'no' })).status).toBe(400);
      const res = await ops.post(`${base}/reject`).send({ reason: 'We need heroes in Maadi only this month' });
      expect(res.body.stage).toBe('REJECTED');
      const me = await a.v.get(`${PUB}/hero-applications/me`);
      expect(me.body).toMatchObject({ stage: 'REJECTED', rejectReason: 'We need heroes in Maadi only this month', canUpload: false });
      expect((await a.v.get(`${PUB}/hero-applications/me/training`)).body.code).toBe('APPLICATION_CLOSED');
      expect((await ops.post(`${base}/stage`).send({ stage: 'INTERVIEW' })).status).toBe(409);
      expect((await ops.post(`${base}/activate`).send({ employmentType: 'FREELANCE' })).status).toBe(409);
      // They may apply again.
      expect((await visitor(t).post(`${PUB}/otp`).send({ phone: a.form.phone, flow: 'hero-signup' })).status).toBe(200);
    });
  });

  describe('training', () => {
    it('Ops manages modules and the question bank; the right answer must be an option', async () => {
      const mod = await ops.post(`${API}/growth/training/modules`).send({ titleAr: 'استلام الكاش', titleEn: 'Collecting cash', bodyAr: 'عد الفلوس قدام العميل', bodyEn: 'Count the cash in front of the customer', videoUrl: 'https://example.com/v', sortOrder: 9, isActive: false });
      expect(mod.status).toBe(201);
      expect((await ops.post(`${API}/growth/training/modules`).send({ titleAr: 'x', titleEn: 'Lesson', bodyAr: 'نص', bodyEn: 'Body', videoUrl: 'http://insecure' })).status).toBe(400);
      const patched = await ops.patch(`${API}/growth/training/modules/${mod.body.id}`).send({ titleEn: 'Collecting cash safely' });
      expect(patched.body.titleEn).toBe('Collecting cash safely');

      const bad = await ops.post(`${API}/growth/training/questions`).send({ moduleId: mod.body.id, textAr: 'سؤال؟', textEn: 'Question?', options: [{ ar: 'أ', en: 'A' }, { ar: 'ب', en: 'B' }], correctIndex: 3 });
      expect(bad.body.code).toBe('INVALID_CORRECT_ANSWER');
      const q = await ops.post(`${API}/growth/training/questions`).send({ moduleId: mod.body.id, textAr: 'تعد الفلوس فين؟', textEn: 'Where do you count the cash?', options: [{ ar: 'في البيت', en: 'At home' }, { ar: 'قدام العميل', en: 'In front of the customer' }], correctIndex: 1, isActive: false });
      expect(q.status).toBe(201);
      const modules = await dispatcher.get(`${API}/growth/training/modules`);
      expect(modules.body.find((m: any) => m.id === mod.body.id)).toMatchObject({ questionsCount: 1 });
      expect((await ops.delete(`${API}/growth/training/questions/${q.body.id}`)).status).toBe(200);
      expect((await ops.delete(`${API}/growth/training/modules/${mod.body.id}`)).status).toBe(200);
      expect((await ops.get(`${API}/growth/training/modules`)).body.some((m: any) => m.id === mod.body.id)).toBe(false);
    });

    it('a hero reads every module before the quiz; questions never carry the answer; answers are scored against the pass mark', async () => {
      await setGrowth(t, { trainingPassMarkPct: 75, trainingQuestionsPerAttempt: 4 });
      const hero = await t.as('hero2');
      const overview = await hero.get(`${API}/hero/training`);
      expect(overview.status).toBe(200);
      expect(overview.body).toMatchObject({ passMarkPct: 75, questionsPerAttempt: 4, quiz: { available: true } });
      expect(overview.body.modules).toHaveLength(2);

      const locked = await hero.post(`${API}/hero/training/attempts`).send({});
      if (!overview.body.quiz.unlocked) {
        expect(locked.status).toBe(422);
        expect(locked.body.code).toBe('MODULES_NOT_COMPLETED');
      }
      for (const m of overview.body.modules) {
        const done = await hero.post(`${API}/hero/training/modules/${m.id}/complete`).send({});
        expect(done.status).toBe(200);
      }
      // Idempotent.
      await hero.post(`${API}/hero/training/modules/${overview.body.modules[0].id}/complete`).send({});
      expect((await hero.post(`${API}/hero/training/modules/nope/complete`).send({})).status).toBe(404);

      const start = await hero.post(`${API}/hero/training/attempts`).send({});
      expect(start.status).toBe(201);
      expect(start.body.questions).toHaveLength(4);
      expect(JSON.stringify(start.body)).not.toContain('correctIndex');
      // Starting again resumes the same attempt.
      expect((await hero.post(`${API}/hero/training/attempts`).send({})).body.attemptId).toBe(start.body.attemptId);
      expect((await hero.post(`${API}/hero/training/attempts/${start.body.attemptId}/submit`).send({ answers: [1, 1] })).body.code).toBe('ANSWERS_MISMATCH');
      // 3 of 4 right = 75 % → passes a 75 % mark.
      const res = await hero.post(`${API}/hero/training/attempts/${start.body.attemptId}/submit`).send({ answers: [1, 1, 1, 0] });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ correctCount: 3, totalCount: 4, scorePct: 75, passed: true });
      expect(res.body.review).toHaveLength(4);
      expect((await hero.post(`${API}/hero/training/attempts/${start.body.attemptId}/submit`).send({ answers: [1, 1, 1, 1] })).body.code).toBe('ATTEMPT_ALREADY_SUBMITTED');

      // Another hero cannot submit someone else's attempt; brands have no hero routes.
      const other = await t.as('hero3');
      expect((await other.post(`${API}/hero/training/attempts/${start.body.attemptId}/submit`).send({ answers: [1, 1, 1, 1] })).status).toBe(404);
      expect((await (await t.as('brandNile')).get(`${API}/hero/training`)).status).toBe(403);

      const report = await ops.get(`${API}/growth/training/attempts?passed=true`);
      expect(report.status).toBe(200);
      expect(report.body.data.some((r: any) => r.id === start.body.attemptId && r.scorePct === 75 && r.name)).toBe(true);
      await setGrowth(t);
    });
  });
});
