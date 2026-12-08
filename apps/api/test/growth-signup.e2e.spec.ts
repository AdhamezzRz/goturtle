import { and, eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { ACCOUNTS, type TestContext } from './helpers';
import { bootTestApp, type Agent } from './ops-factories';
import {
  API, BRAND_DOCS, PASSWORD, PDF, PNG, PUB, acceptAllDocuments, auditOf, brandForm, e164, localPhone, otpFor, setGrowth, submitBrandApplication, submitHeroApplication,
  upload, uploadDocs, visitor,
} from './growth-factories';

describe('Growth — brand self-signup with KYC', () => {
  let t: TestContext;
  let ops: Agent;
  let dispatcher: Agent;

  beforeAll(async () => {
    t = await bootTestApp();
    await setGrowth(t);
    ops = await t.as('ops');
    dispatcher = await t.as('dispatcher');
  });
  afterAll(async () => {
    await setGrowth(t);
    await t.close();
  });

  describe('public form', () => {
    it('tells the form which flows are open and which documents are needed, without signing in', async () => {
      const res = await visitor(t).get(`${PUB}/config`);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ signupEnabled: true, recruitmentEnabled: true, calculatorEnabled: true, maxDocumentMb: 5 });
      expect(res.body.brandDocuments).toEqual([...BRAND_DOCS]);
      expect(res.body.businessTypes).toContain('FASHION');
      expect(res.body.documentMime).toEqual(expect.arrayContaining(['image/jpeg', 'application/pdf']));
    });

    it('accepts photos and PDFs, and refuses other types, empty requests and oversized files', async () => {
      const v = visitor(t);
      const png = await v.post(`${PUB}/uploads?flow=brand`).attach('file', PNG, { filename: 'cr.png', contentType: 'image/png' });
      expect(png.status).toBe(201);
      expect(png.body.url).toMatch(/^\/api\/v1\/files\/kyc_document\/\d{4}-\d{2}\/[a-z0-9]+\.png$/);
      expect(png.body.sizeBytes).toBe(PNG.length);
      const served = await v.get(png.body.url);
      expect(served.status).toBe(200);
      expect(served.headers['content-type']).toContain('image/png');

      const pdf = await v.post(`${PUB}/uploads?flow=brand`).attach('file', PDF, { filename: 'tax.pdf', contentType: 'application/pdf' });
      expect(pdf.status).toBe(201);

      const text = await v.post(`${PUB}/uploads?flow=brand`).attach('file', Buffer.from('hello'), { filename: 'note.txt', contentType: 'text/plain' });
      expect(text.status).toBe(415);
      expect(text.body.code).toBe('FILE_TYPE');
      const csv = await v.post(`${PUB}/uploads?flow=brand`).attach('file', Buffer.from('a,b\n1,2\n'), { filename: 'x.csv', contentType: 'text/csv' });
      expect(csv.body.code).toBe('FILE_TYPE');
      // Declared as a photo but the content is not one.
      const fake = await v.post(`${PUB}/uploads?flow=brand`).attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'id.png', contentType: 'image/png' });
      expect(fake.status).toBeGreaterThanOrEqual(400);

      expect((await v.post(`${PUB}/uploads?flow=brand`)).body.code).toBe('FILE_REQUIRED');
      expect((await v.post(`${PUB}/uploads?flow=nope`).attach('file', PNG, { filename: 'a.png', contentType: 'image/png' })).status).toBe(400);

      await setGrowth(t, { maxDocumentMb: 1 });
      const big = Buffer.concat([PNG, Buffer.alloc(1024 * 1024 + 10)]);
      const tooBig = await v.post(`${PUB}/uploads?flow=brand`).attach('file', big, { filename: 'big.png', contentType: 'image/png' });
      expect(tooBig.status).toBe(413);
      expect(tooBig.body.code).toBe('FILE_TOO_LARGE');
      await setGrowth(t);
    });

    it('creates a pending application — not a brand — and tells the applicant and Ops', async () => {
      const a = await submitBrandApplication(t, { estimate: { pickupZoneId: null, deliveryZoneId: 'zone', weightGrams: 1000, codAmountCents: 50_000, serviceLevel: 'STANDARD', totalFeesCents: 6_500 } });
      expect(a.code).toMatch(/^BA-\d{6}$/);
      expect(a.application).toMatchObject({ status: 'SUBMITTED', missingDocuments: [], rejectedDocuments: [], canEdit: false, canUpload: true, phone: e164(a.form.phone as string) });
      expect(a.application.documents).toHaveLength(4);
      expect(a.application.documents.every((d: any) => d.status === 'PENDING')).toBe(true);
      expect(a.application.estimate.totalFeesCents).toBe(6_500);
      expect(JSON.stringify(a.application)).not.toContain('passwordHash');

      // Nothing live yet: no user, no brand.
      expect(await t.db.select().from(s.users).where(eq(s.users.phone, e164(a.form.phone as string)))).toHaveLength(0);
      expect(await t.db.select().from(s.brands).where(eq(s.brands.email, a.form.email as string))).toHaveLength(0);
      const [row] = await t.db.select().from(s.brandApplications).where(eq(s.brandApplications.id, a.id));
      expect(row.passwordHash).not.toContain(PASSWORD);
      expect(row.brandId).toBeNull();

      const sms = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'application_received')));
      expect(sms).toHaveLength(1);
      expect(sms[0].body).toContain(a.code);
      const opsUser = (await t.login('ops')).user;
      const bell = await t.db.select().from(s.notifications).where(and(eq(s.notifications.userId, opsUser.id), eq(s.notifications.template, 'brand_application_new')));
      expect(bell.some((n) => `${n.title} ${n.body}`.includes(a.code))).toBe(true);
      expect((await auditOf(t, a.id)).map((l) => l.action)).toContain('brand_application.submit');
    });

    it('validates the form: phone code, password, documents', async () => {
      const v = visitor(t);
      const form = await brandForm(t, v);
      const otp = await otpFor(v, form.phone, 'brand-signup');

      const weak = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, password: 'short' });
      expect(weak.status).toBe(400);
      const badEmail = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, email: 'not-an-email' });
      expect(badEmail.status).toBe(400);
      const badZone = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, pickupZoneId: 'nope' });
      expect(badZone.body.code).toBe('INVALID_ZONE');

      const missing = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, documents: form.documents.slice(0, 2) });
      expect(missing.status).toBe(400);
      expect(missing.body.code).toBe('MISSING_DOCUMENTS');
      expect(missing.body.details.missing).toEqual(['NATIONAL_ID_FRONT', 'NATIONAL_ID_BACK']);

      const heroDoc = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, documents: [...form.documents, { type: 'DRIVING_LICENSE', url: form.documents[0].url }] });
      expect(heroDoc.body.code).toBe('DOCUMENT_NOT_NEEDED');
      const sameFile = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, documents: form.documents.map((d) => ({ ...d, url: form.documents[0].url })) });
      expect(sameFile.body.code).toBe('DOCUMENT_REUSED');
      // A file uploaded for the hero form, or a made-up address, is not a KYC upload.
      const foreign = await upload(v, 'hero');
      const wrongFolder = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, documents: [{ type: 'TAX_CARD', url: foreign }, ...form.documents.filter((d) => d.type !== 'TAX_CARD')] });
      expect(wrongFolder.body.code).toBe('DOCUMENT_NOT_FOUND');
      const external = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, documents: [{ type: 'TAX_CARD', url: 'https://evil.example/x.png' }, ...form.documents.slice(1)] });
      expect(external.status).toBe(400);

      const wrongOtp = await v.post(`${PUB}/brand-applications`).send({ ...form, otp: otp === '000000' ? '111111' : '000000' });
      expect(wrongOtp.status).toBeGreaterThanOrEqual(400);
      expect(await t.db.select().from(s.brandApplications).where(eq(s.brandApplications.phone, e164(form.phone)))).toHaveLength(0);

      // None of the failures above used the code up.
      const ok = await v.post(`${PUB}/brand-applications`).send({ ...form, otp });
      expect(ok.status).toBe(201);

      // Somebody else's uploaded document cannot be attached to a new application.
      const v2 = visitor(t);
      const form2 = await brandForm(t, v2);
      const otp2 = await otpFor(v2, form2.phone, 'brand-signup');
      const stolen = await v2.post(`${PUB}/brand-applications`).send({ ...form2, otp: otp2, documents: [{ type: 'TAX_CARD', url: form.documents[1].url }, ...form2.documents.filter((d) => d.type !== 'TAX_CARD')] });
      expect(stolen.body.code).toBe('DOCUMENT_NOT_FOUND');
    });

    it('detects duplicate phone, e-mail and tax number', async () => {
      const first = await submitBrandApplication(t);
      const v = visitor(t);

      // Same phone: stopped before a code is even sent.
      const samePhone = await v.post(`${PUB}/otp`).send({ phone: first.form.phone, flow: 'brand-signup' });
      expect(samePhone.status).toBe(409);
      expect(samePhone.body.code).toBe('APPLICATION_EXISTS');
      // A phone that already has an account.
      const taken = await v.post(`${PUB}/otp`).send({ phone: ACCOUNTS.brandNile.identifier, flow: 'brand-signup' });
      expect(taken.body.code).toBe('PHONE_TAKEN');
      expect((await v.post(`${PUB}/otp`).send({ phone: '12345', flow: 'brand-signup' })).body.code).toBe('INVALID_PHONE');

      const form = await brandForm(t, v);
      const otp = await otpFor(v, form.phone, 'brand-signup');
      const sameEmail = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, email: (first.form.email as string).toUpperCase() });
      expect(sameEmail.status).toBe(409);
      expect(sameEmail.body).toMatchObject({ code: 'APPLICATION_EXISTS', details: { field: 'email' } });
      // Dashes do not hide a tax number that is already in an open application.
      const tax = first.form.taxNumber as string;
      const sameTax = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, taxNumber: `${tax.slice(0, 3)}-${tax.slice(3, 6)}-${tax.slice(6)}` });
      expect(sameTax.body).toMatchObject({ code: 'APPLICATION_EXISTS', details: { field: 'taxNumber' } });

      const [nile] = await t.db.select().from(s.brands).where(eq(s.brands.code, 'NILE')).limit(1);
      if (nile?.email) {
        const brandEmail = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, email: nile.email });
        expect(brandEmail.body.code).toBe('EMAIL_TAKEN');
      }
      await t.db.update(s.brands).set({ taxId: '555666777' }).where(eq(s.brands.id, nile.id));
      const brandTax = await v.post(`${PUB}/brand-applications`).send({ ...form, otp, taxNumber: '555-666-777' });
      expect(brandTax.body.code).toBe('TAX_NUMBER_TAKEN');
      await t.db.update(s.brands).set({ taxId: null }).where(eq(s.brands.id, nile.id));

      // Ops sees the look-alikes when two applications share a commercial register number.
      const twin = await submitBrandApplication(t, { commercialRegNo: first.form.commercialRegNo });
      const detail = await ops.get(`${API}/growth/brand-applications/${twin.id}`);
      expect(detail.body.duplicates).toEqual([expect.objectContaining({ kind: 'APPLICATION', id: first.id, fields: ['commercialRegNo'] })]);
    });

    it('can be closed from Settings', async () => {
      await setGrowth(t, { signupEnabled: false });
      const res = await visitor(t).post(`${PUB}/otp`).send({ phone: localPhone('011'), flow: 'brand-signup' });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('SIGNUP_CLOSED');
      expect((await visitor(t).get(`${PUB}/config`)).body.signupEnabled).toBe(false);
      await setGrowth(t);
    });
  });

  describe('application status screen', () => {
    it('needs the applicant session of that application', async () => {
      const a = await submitBrandApplication(t);
      const me = await a.v.get(`${PUB}/brand-applications/me`);
      expect(me.status).toBe(200);
      expect(me.body.code).toBe(a.code);

      const anon = visitor(t);
      const none = await anon.get(`${PUB}/brand-applications/me`);
      expect(none.status).toBe(401);
      expect(none.body.code).toBe('APPLICANT_SESSION_REQUIRED');
      anon.setToken('not-a-token');
      expect((await anon.get(`${PUB}/brand-applications/me`)).status).toBe(401);
      // A staff access token is not an applicant session, and a hero applicant session is not a brand one.
      anon.setToken((await t.login('ops')).token);
      expect((await anon.get(`${PUB}/brand-applications/me`)).status).toBe(401);
      const hero = await submitHeroApplication(t);
      anon.setToken(hero.token);
      expect((await anon.get(`${PUB}/brand-applications/me`)).status).toBe(401);
      // …and an applicant session opens nothing in the real portals.
      const portal = await t.http().get(`${API}/orders`).set('Authorization', `Bearer ${a.token}`);
      expect(portal.status).toBe(401);
    });

    it('signs the applicant in again with phone + password', async () => {
      const a = await submitBrandApplication(t);
      const v = visitor(t);
      const ok = await v.post(`${PUB}/brand-applications/login`).send({ phone: a.form.phone, password: PASSWORD });
      expect(ok.status).toBe(200);
      expect(ok.body.application.id).toBe(a.id);
      v.setToken(ok.body.token);
      expect((await v.get(`${PUB}/brand-applications/me`)).body.id).toBe(a.id);

      const wrong = await v.post(`${PUB}/brand-applications/login`).send({ phone: a.form.phone, password: 'Wrong@12345' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.code).toBe('INVALID_CREDENTIALS');
      const unknown = await v.post(`${PUB}/brand-applications/login`).send({ phone: localPhone('011'), password: PASSWORD });
      expect(unknown.body.code).toBe('INVALID_CREDENTIALS');
    });
  });

  describe('Ops approval queue', () => {
    it('is for staff with brand permissions only', async () => {
      const a = await submitBrandApplication(t);
      expect((await t.http().get(`${API}/growth/brand-applications`)).status).toBe(401);
      const brand = await t.as('brandNile');
      expect((await brand.get(`${API}/growth/brand-applications`)).status).toBe(403);
      expect((await brand.get(`${API}/growth/brand-applications/${a.id}`)).status).toBe(403);
      const hero = await t.as('hero1');
      expect((await hero.get(`${API}/growth/brand-applications`)).status).toBe(403);
      // Dispatchers may look, not decide.
      expect((await dispatcher.get(`${API}/growth/brand-applications/${a.id}`)).status).toBe(200);
      expect((await dispatcher.post(`${API}/growth/brand-applications/${a.id}/approve`).send({})).status).toBe(403);
      expect((await dispatcher.post(`${API}/growth/brand-applications/${a.id}/reject`).send({ reason: 'not allowed to do this' })).status).toBe(403);
      const [row] = await t.db.select().from(s.brandApplications).where(eq(s.brandApplications.id, a.id));
      expect(row.status).toBe('SUBMITTED');
    });

    it('lists applications with counts per status and finds them by name, code or phone', async () => {
      const a = await submitBrandApplication(t);
      const list = await ops.get(`${API}/growth/brand-applications?status=SUBMITTED&q=${encodeURIComponent(a.form.businessName as string)}`);
      expect(list.status).toBe(200);
      expect(list.body.data).toHaveLength(1);
      expect(list.body.data[0]).toMatchObject({ id: a.id, code: a.code, status: 'SUBMITTED', pickupZone: { nameEn: expect.any(String) } });
      expect(list.body.data[0].passwordHash).toBeUndefined();
      expect(list.body.counts.SUBMITTED).toBeGreaterThanOrEqual(1);
      expect((await ops.get(`${API}/growth/brand-applications?q=${a.code}`)).body.data.map((r: any) => r.id)).toEqual([a.id]);
      expect((await ops.get(`${API}/growth/brand-applications?q=${a.form.phone}`)).body.data.map((r: any) => r.id)).toEqual([a.id]);
      expect((await ops.get(`${API}/growth/brand-applications?status=NOPE`)).status).toBe(400);
      expect((await ops.get(`${API}/growth/brand-applications/nope`)).status).toBe(404);
    });

    it('request changes → the applicant fixes details, re-uploads the rejected document and resubmits', async () => {
      const a = await submitBrandApplication(t);
      const base = `${API}/growth/brand-applications/${a.id}`;
      const detail = await ops.get(base);
      expect(detail.body.documentState).toMatchObject({ allAccepted: false, missing: [], rejected: [] });
      expect(detail.body.suggestedCode).toMatch(/^[A-Z0-9]{2,12}$/);
      expect(detail.body.passwordHash).toBeUndefined();
      const taxCard = detail.body.documents.find((d: any) => d.type === 'TAX_CARD');

      // Nothing can be approved before the documents are checked.
      const early = await ops.post(`${base}/approve`).send({});
      expect(early.status).toBe(422);
      expect(early.body.code).toBe('DOCUMENTS_NOT_ACCEPTED');
      // The applicant cannot edit or resubmit while Ops is reviewing.
      expect((await a.v.patch(`${PUB}/brand-applications/me`).send({ businessName: 'New name' })).body.code).toBe('APPLICATION_LOCKED');
      expect((await a.v.post(`${PUB}/brand-applications/me/resubmit`).send({})).status).toBe(409);

      const noNote = await ops.post(`${base}/documents/${taxCard.id}/review`).send({ status: 'REJECTED' });
      expect(noNote.body.code).toBe('NOTE_REQUIRED');
      const rejected = await ops.post(`${base}/documents/${taxCard.id}/review`).send({ status: 'REJECTED', note: 'The photo is blurry' });
      expect(rejected.status).toBe(200);
      expect(rejected.body.documentState.rejected).toEqual(['TAX_CARD']);
      await ops.post(`${base}/notes`).send({ body: 'Called the owner, sounds legit' });

      expect((await ops.post(`${base}/request-changes`).send({ reason: 'x' })).status).toBe(400);
      const asked = await ops.post(`${base}/request-changes`).send({ reason: 'Please upload a clear tax card' });
      expect(asked.status).toBe(200);
      expect(asked.body.status).toBe('CHANGES_REQUESTED');
      const sms = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'application_update')));
      expect(sms).toHaveLength(1);
      expect(sms[0].body).toContain('Please upload a clear tax card');

      // The applicant sees what is wrong — but never the internal note.
      const me = await a.v.get(`${PUB}/brand-applications/me`);
      expect(me.body).toMatchObject({ status: 'CHANGES_REQUESTED', decisionReason: 'Please upload a clear tax card', rejectedDocuments: ['TAX_CARD'], canEdit: true, canResubmit: false });
      expect(me.body.documents.find((d: any) => d.type === 'TAX_CARD')).toMatchObject({ status: 'REJECTED', reviewNote: 'The photo is blurry' });
      expect(JSON.stringify(me.body)).not.toContain('sounds legit');

      const notYet = await a.v.post(`${PUB}/brand-applications/me/resubmit`).send({});
      expect(notYet.status).toBe(422);
      expect(notYet.body.code).toBe('DOCUMENTS_INCOMPLETE');

      const edited = await a.v.patch(`${PUB}/brand-applications/me`).send({ businessName: 'Lotus Home Egypt', pickupAddress: '14 Makram Ebeid, Nasr City' });
      expect(edited.status).toBe(200);
      expect(edited.body.businessName).toBe('Lotus Home Egypt');
      const other = await submitBrandApplication(t);
      expect((await a.v.patch(`${PUB}/brand-applications/me`).send({ email: other.form.email })).body.code).toBe('APPLICATION_EXISTS');

      const url = await upload(a.v, 'brand');
      const replaced = await a.v.post(`${PUB}/brand-applications/me/documents`).send({ type: 'TAX_CARD', url });
      expect(replaced.status).toBe(200);
      expect(replaced.body).toMatchObject({ rejectedDocuments: [], canResubmit: true });
      expect(replaced.body.documents).toHaveLength(4);
      // (Build the body before creating the request: supertest closes its ad-hoc server between requests.)
      const licence = await upload(a.v, 'brand');
      expect((await a.v.post(`${PUB}/brand-applications/me/documents`).send({ type: 'DRIVING_LICENSE', url: licence })).body.code).toBe('DOCUMENT_NOT_NEEDED');

      const back = await a.v.post(`${PUB}/brand-applications/me/resubmit`).send({});
      expect(back.status).toBe(200);
      expect(back.body.status).toBe('SUBMITTED');

      // Ops keeps the history: the rejected scan is still there, marked as replaced.
      const after = await ops.get(base);
      const taxCards = after.body.documents.filter((d: any) => d.type === 'TAX_CARD');
      expect(taxCards).toHaveLength(2);
      expect(taxCards.filter((d: any) => d.supersededAt)).toHaveLength(1);
      expect(after.body.events.some((e: any) => e.kind === 'NOTE' && e.internal && e.body.includes('sounds legit'))).toBe(true);
      const old = await ops.post(`${base}/documents/${taxCard.id}/review`).send({ status: 'ACCEPTED' });
      expect(old.body.code).toBe('DOCUMENT_SUPERSEDED');
      const actions = (await auditOf(t, a.id)).map((l) => l.action);
      expect(actions).toEqual(expect.arrayContaining(['brand_application.submit', 'brand_application.document_review', 'brand_application.request_changes', 'brand_application.update', 'brand_application.document_upload', 'brand_application.resubmit']));
    });

    it('approve creates the brand, its owner (same password) and pickup location on the default plan, and welcomes the owner', async () => {
      const a = await submitBrandApplication(t);
      const base = `${API}/growth/brand-applications/${a.id}`;
      await acceptAllDocuments(ops, 'brand-applications', a.id);
      expect((await ops.post(`${base}/approve`).send({ code: 'bad code!' })).status).toBe(400);
      expect((await ops.post(`${base}/approve`).send({ code: 'NILE' })).status).toBeGreaterThanOrEqual(400);
      // A failed approval leaves the application in the queue.
      expect((await ops.get(base)).body).toMatchObject({ status: 'SUBMITTED', brandId: null });

      const res = await ops.post(`${base}/approve`).send({});
      expect(res.status).toBe(200);
      expect(res.body.application).toMatchObject({ status: 'APPROVED', brandId: res.body.brand.id });
      const [brand] = await t.db.select().from(s.brands).where(eq(s.brands.id, res.body.brand.id));
      const [defaultPlan] = await t.db.select().from(s.pricingPlans).where(eq(s.pricingPlans.isDefault, true)).limit(1);
      expect(brand).toMatchObject({ name: a.form.businessName, status: 'ACTIVE', phone: e164(a.form.phone as string), email: a.form.email, pricingPlanId: defaultPlan.id, taxId: a.form.taxNumber, commercialRegNo: a.form.commercialRegNo });
      const locations = await t.db.select().from(s.brandLocations).where(eq(s.brandLocations.brandId, brand.id));
      expect(locations).toHaveLength(1);
      expect(locations[0]).toMatchObject({ zoneId: a.form.pickupZoneId, addressLine: a.form.pickupAddress, isDefault: true });
      const owners = await t.db.select().from(s.users).where(eq(s.users.brandId, brand.id));
      expect(owners).toHaveLength(1);
      expect(owners[0]).toMatchObject({ role: 'BRAND_OWNER', phone: e164(a.form.phone as string), name: 'Sara Adel', status: 'ACTIVE' });

      // The owner signs in to the real portal with the password chosen at signup.
      const login = await t.http().post(`${API}/auth/login`).send({ identifier: a.form.phone, password: PASSWORD });
      expect(login.status).toBe(200);
      expect(login.body.user.brandId).toBe(brand.id);
      const orders = await t.http().get(`${API}/orders`).set('Authorization', `Bearer ${login.body.accessToken}`);
      expect(orders.status).toBe(200);

      const welcome = await t.db.select().from(s.notifications).where(and(eq(s.notifications.userId, owners[0].id), eq(s.notifications.template, 'brand_approved')));
      expect(welcome.length).toBeGreaterThanOrEqual(1);
      const sms = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'brand_approved'), eq(s.notifications.channel, 'SMS')));
      expect(sms).toHaveLength(1);
      // No temporary password was texted: the applicant chose one.
      expect(await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'user_invited')))).toHaveLength(0);
      expect((await auditOf(t, a.id)).map((l) => l.action)).toContain('brand_application.approve');

      // Decided once.
      const again = await ops.post(`${base}/approve`).send({});
      expect(again.status).toBe(409);
      expect((await ops.post(`${base}/reject`).send({ reason: 'changed my mind' })).status).toBe(409);
      expect(await t.db.select().from(s.brands).where(eq(s.brands.email, a.form.email as string))).toHaveLength(1);
      expect((await a.v.get(`${PUB}/brand-applications/me`)).body).toMatchObject({ status: 'APPROVED', canUpload: false, canEdit: false });
      expect((await visitor(t).post(`${PUB}/otp`).send({ phone: a.form.phone, flow: 'brand-signup' })).body.code).toBe('PHONE_TAKEN');
    });

    it('two approvals at the same moment create one brand', async () => {
      const a = await submitBrandApplication(t);
      await acceptAllDocuments(ops, 'brand-applications', a.id);
      const admin = await t.as('admin');
      const results = await Promise.all([
        ops.post(`${API}/growth/brand-applications/${a.id}/approve`).send({}),
        admin.post(`${API}/growth/brand-applications/${a.id}/approve`).send({}),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await t.db.select().from(s.brands).where(eq(s.brands.email, a.form.email as string))).toHaveLength(1);
      expect(await t.db.select().from(s.users).where(eq(s.users.phone, e164(a.form.phone as string)))).toHaveLength(1);
    });

    it('reject tells the applicant why, and they may apply again later', async () => {
      const a = await submitBrandApplication(t);
      const base = `${API}/growth/brand-applications/${a.id}`;
      expect((await ops.post(`${base}/reject`).send({})).status).toBe(400);
      const res = await ops.post(`${base}/reject`).send({ reason: 'We do not ship this kind of product' });
      expect(res.status).toBe(200);
      expect(res.body.status).toBe('REJECTED');
      const me = await a.v.get(`${PUB}/brand-applications/me`);
      expect(me.body).toMatchObject({ status: 'REJECTED', decisionReason: 'We do not ship this kind of product', canUpload: false, canEdit: false });
      const late = await upload(a.v, 'brand');
      expect((await a.v.post(`${PUB}/brand-applications/me/documents`).send({ type: 'TAX_CARD', url: late })).body.code).toBe('APPLICATION_CLOSED');
      const sms = await t.db.select().from(s.notifications).where(and(eq(s.notifications.recipient, e164(a.form.phone as string)), eq(s.notifications.template, 'application_update')));
      expect(sms).toHaveLength(1);
      expect(await t.db.select().from(s.brands).where(eq(s.brands.email, a.form.email as string))).toHaveLength(0);
      expect((await ops.post(`${base}/approve`).send({})).status).toBe(409);
      expect((await auditOf(t, a.id)).map((l) => l.action)).toContain('brand_application.reject');

      // A rejected applicant can start over with the same phone.
      const v = visitor(t);
      const documents = await uploadDocs(v, 'brand', BRAND_DOCS);
      const otp = await otpFor(v, a.form.phone as string, 'brand-signup');
      const again = await v.post(`${PUB}/brand-applications`).send({ ...a.form, documents, otp });
      expect(again.status).toBe(201);
    });
  });
});
