import { HttpStatus, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { and, asc, count, desc, eq, inArray, like, ne, or, type SQL } from 'drizzle-orm';
import { normalizeEgyptPhone } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { brandApplications, brands, pricingPlans, referrals, users, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { OtpService } from '../../core/otp.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { likeEscape } from '../../db/helpers';
import { config } from '../../config';
import { hashPassword } from '../auth/auth.service';
import { BrandsService } from '../brands/brands.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { ApplicationKitService } from './application-kit.service';
import { ReferralsService } from './referrals.service';
import {
  BRAND_DOC_TYPES, BRAND_OPEN_STATUSES, BRAND_STATUS_PHRASE, BUSINESS_TYPE_LABEL,
  type BrandApplicationStatus, type BusinessType,
} from './growth.constants';
import type {
  ApplicantLoginDto, ApproveBrandApplicationDto, CreateBrandApplicationDto, DocumentInputDto, ListBrandApplicationsQuery, ReviewDocumentDto,
  UpdateBrandApplicationDto,
} from './growth.dto';

type AppRow = typeof brandApplications.$inferSelect;
const OWNER = 'BRAND' as const;
/** bcrypt hash compared against when the phone has no application, so timing does not reveal it. */
const DUMMY_HASH = bcrypt.hashSync('no-such-application', 10);

export const applicationStatusUrl = (kind: 'brand' | 'hero') => `${config.appUrl}/${kind === 'brand' ? 'signup' : 'join'}/status`;

/**
 * Brand self-signup with KYC. An application is NOT a brand: the brand, its
 * owner user and its default pickup location are created by BrandsService
 * only when Ops approves (the owner keeps the password chosen at signup).
 *
 *   SUBMITTED ⇄ CHANGES_REQUESTED → APPROVED | REJECTED
 */
@Injectable()
export class BrandApplicationsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly otp: OtpService,
    private readonly sequences: SequenceService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly brandsService: BrandsService,
    private readonly kit: ApplicationKitService,
    private readonly referralsService: ReferralsService,
  ) {}

  // ------------------------------------------------------------------ applicant side

  /** Checked before the OTP is sent, so nobody waits for a code they cannot use. */
  async assertCanApply(phoneRaw: string): Promise<string> {
    const growth = await this.settings.get('growth');
    if (!growth.signupEnabled) throw new DomainError('SIGNUP_CLOSED', 'We are not accepting new brand applications right now', HttpStatus.FORBIDDEN);
    const phone = this.phone(phoneRaw);
    await this.assertNoDuplicate({ phone });
    return phone;
  }

  async submit(dto: CreateBrandApplicationDto, meta: RequestMetaInfo) {
    const phone = await this.assertCanApply(dto.phone);
    const email = dto.email.trim().toLowerCase();
    const taxNumber = this.tax(dto.taxNumber);
    await this.assertNoDuplicate({ phone, email, taxNumber });
    await this.assertZone(dto.pickupZoneId);
    const docs = await this.kit.resolveDocuments(OWNER, dto.documents, BRAND_DOC_TYPES);
    this.kit.assertComplete(OWNER, docs.map((d) => d.type));
    const referralCode = await this.referralsService.acceptCode(dto.referralCode);
    // Last: a wrong code must not be burnt by a validation error above.
    await this.otp.verify(phone, 'LOGIN', dto.otp);
    const passwordHash = await hashPassword(dto.password);

    const created = await this.db.transaction(async (tx) => {
      const code = await this.sequences.code('BA', 'brand_application', 6, tx);
      const [row] = await tx
        .insert(brandApplications)
        .values({
          code, status: 'SUBMITTED', businessName: dto.businessName.trim(), ownerName: dto.ownerName.trim(), phone, email, passwordHash,
          businessType: dto.businessType, monthlyOrders: dto.monthlyOrders, pickupAddress: dto.pickupAddress.trim(), pickupZoneId: dto.pickupZoneId,
          commercialRegNo: dto.commercialRegNo?.trim() || null, taxNumber, locale: dto.locale ?? 'ar', estimate: dto.estimate ? { ...dto.estimate, pickupZoneId: dto.estimate.pickupZoneId ?? null } : null, referralCode,
        })
        .$returningId();
      await this.kit.attach(tx, OWNER, row.id, docs);
      await this.kit.addEvent(tx, OWNER, row.id, { kind: 'STATUS', toStatus: 'SUBMITTED' });
      if (referralCode) await this.referralsService.createPending(tx, { code: referralCode, refereeType: 'BRAND', refereeName: dto.businessName, brandApplicationId: row.id });
      await this.audit.record(null, { action: 'brand_application.submit', entity: 'BrandApplication', entityId: row.id, after: { code, businessName: dto.businessName, phone, email, taxNumber } }, meta, tx);
      return this.load(row.id, tx);
    });

    await this.notifications
      .queue({ channel: 'SMS', to: phone, template: 'application_received', locale: created.locale, vars: { code: created.code, link: applicationStatusUrl('brand') }, data: { brandApplicationId: created.id } })
      .catch(() => undefined);
    await this.notifyStaff(created);
    return { token: await this.kit.signToken(OWNER, created.id), application: await this.applicantView(created) };
  }

  /** Phone + the password chosen at signup → a session for the application status screen. */
  async login(dto: ApplicantLoginDto) {
    const phone = normalizeEgyptPhone(dto.phone);
    const [app] = phone ? await this.db.select().from(brandApplications).where(eq(brandApplications.phone, phone)).orderBy(desc(brandApplications.createdAt)).limit(1) : [];
    const ok = await bcrypt.compare(dto.password, app?.passwordHash ?? DUMMY_HASH);
    if (!app || !ok) throw new DomainError('INVALID_CREDENTIALS', 'Wrong phone or password', HttpStatus.UNAUTHORIZED);
    return { token: await this.kit.signToken(OWNER, app.id), application: await this.applicantView(app) };
  }

  async mine(applicationId: string) {
    return this.applicantView(await this.load(applicationId));
  }

  /** The applicant replaces a missing or rejected document. */
  async addDocument(applicationId: string, dto: DocumentInputDto, meta: RequestMetaInfo) {
    const app = await this.load(applicationId);
    this.assertOpen(app);
    const docs = await this.kit.resolveDocuments(OWNER, [dto], BRAND_DOC_TYPES, applicationId);
    await this.db.transaction(async (tx) => {
      await this.kit.attach(tx, OWNER, applicationId, docs);
      await this.kit.addEvent(tx, OWNER, applicationId, { kind: 'DOCUMENT', fromStatus: dto.type, toStatus: 'UPLOADED' });
      await this.audit.record(null, { action: 'brand_application.document_upload', entity: 'BrandApplication', entityId: applicationId, after: { type: dto.type } }, meta, tx);
    });
    return this.mine(applicationId);
  }

  /** The applicant corrects details Ops asked about. */
  async updateMine(applicationId: string, dto: UpdateBrandApplicationDto, meta: RequestMetaInfo) {
    const before = await this.load(applicationId);
    if (before.status !== 'CHANGES_REQUESTED') throw new DomainError('APPLICATION_LOCKED', 'Details can only be edited when we ask for changes', HttpStatus.CONFLICT);
    const patch: Partial<typeof brandApplications.$inferInsert> = {};
    if (dto.businessName !== undefined) patch.businessName = dto.businessName.trim();
    if (dto.ownerName !== undefined) patch.ownerName = dto.ownerName.trim();
    if (dto.email !== undefined) patch.email = dto.email.trim().toLowerCase();
    if (dto.businessType !== undefined) patch.businessType = dto.businessType;
    if (dto.monthlyOrders !== undefined) patch.monthlyOrders = dto.monthlyOrders;
    if (dto.pickupAddress !== undefined) patch.pickupAddress = dto.pickupAddress.trim();
    if (dto.pickupZoneId !== undefined) {
      await this.assertZone(dto.pickupZoneId);
      patch.pickupZoneId = dto.pickupZoneId;
    }
    if (dto.commercialRegNo !== undefined) patch.commercialRegNo = dto.commercialRegNo.trim() || null;
    if (dto.taxNumber !== undefined) patch.taxNumber = this.tax(dto.taxNumber);
    await this.assertNoDuplicate({ email: patch.email ?? undefined, taxNumber: patch.taxNumber ?? undefined }, applicationId);
    if (Object.keys(patch).length) {
      await this.db.transaction(async (tx) => {
        await tx.update(brandApplications).set(patch).where(eq(brandApplications.id, applicationId));
        await this.audit.record(null, { action: 'brand_application.update', entity: 'BrandApplication', entityId: applicationId, before: pickKeys(before, Object.keys(patch)), after: patch }, meta, tx);
      });
    }
    return this.mine(applicationId);
  }

  /** CHANGES_REQUESTED → SUBMITTED once nothing is missing or rejected any more. */
  async resubmit(applicationId: string, meta: RequestMetaInfo) {
    const app = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(brandApplications).where(eq(brandApplications.id, applicationId)).for('update').limit(1);
      if (!row) throw notFound('Application', applicationId);
      if (row.status !== 'CHANGES_REQUESTED') throw new DomainError('INVALID_APPLICATION_STATUS', 'This application is not waiting for changes', HttpStatus.CONFLICT);
      const state = this.kit.documentState(OWNER, await this.kit.currentDocuments(OWNER, applicationId, tx));
      if (state.missing.length || state.rejected.length) {
        throw new DomainError('DOCUMENTS_INCOMPLETE', 'Upload the missing or rejected documents first', HttpStatus.UNPROCESSABLE_ENTITY, { missing: state.missing, rejected: state.rejected });
      }
      await tx.update(brandApplications).set({ status: 'SUBMITTED', submittedAt: new Date() }).where(eq(brandApplications.id, applicationId));
      await this.kit.addEvent(tx, OWNER, applicationId, { kind: 'STATUS', fromStatus: 'CHANGES_REQUESTED', toStatus: 'SUBMITTED' });
      await this.audit.record(null, { action: 'brand_application.resubmit', entity: 'BrandApplication', entityId: applicationId, before: { status: 'CHANGES_REQUESTED' }, after: { status: 'SUBMITTED' } }, meta, tx);
      return row;
    });
    await this.notifyStaff(app);
    return this.mine(applicationId);
  }

  // ------------------------------------------------------------------ Ops queue

  async list(q: ListBrandApplicationsQuery) {
    const conds: SQL[] = [];
    if (q.status) conds.push(eq(brandApplications.status, q.status));
    if (q.q?.trim()) {
      const term = `%${likeEscape(q.q.trim())}%`;
      const phone = normalizeEgyptPhone(q.q);
      conds.push(or(like(brandApplications.businessName, term), like(brandApplications.ownerName, term), like(brandApplications.code, term), like(brandApplications.email, term), phone ? eq(brandApplications.phone, phone) : undefined)!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }], statusCounts] = await Promise.all([
      this.db
        .select({ app: brandApplications, zoneEn: zones.nameEn, zoneAr: zones.nameAr })
        .from(brandApplications)
        .innerJoin(zones, eq(zones.id, brandApplications.pickupZoneId))
        .where(where)
        .orderBy(q.order === 'asc' ? asc(brandApplications.submittedAt) : desc(brandApplications.submittedAt), desc(brandApplications.id))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(brandApplications).where(where),
      this.db.select({ status: brandApplications.status, n: count() }).from(brandApplications).groupBy(brandApplications.status),
    ]);
    return {
      ...paginate(rows.map((r) => ({ ...this.present(r.app), pickupZone: { id: r.app.pickupZoneId, nameEn: r.zoneEn, nameAr: r.zoneAr } })), Number(n), q),
      counts: Object.fromEntries(statusCounts.map((s) => [s.status, Number(s.n)])) as Partial<Record<BrandApplicationStatus, number>>,
    };
  }

  async detail(id: string) {
    const app = await this.load(id);
    const [zone, documents, events, duplicates, suggestedCode, plan, referral] = await Promise.all([
      this.zone(app.pickupZoneId),
      this.kit.allDocuments(OWNER, id),
      this.kit.events(OWNER, id, { forApplicant: false }),
      this.duplicates(app),
      app.brandId ? null : this.generateCode(this.db, app.businessName),
      this.db.select({ id: pricingPlans.id, name: pricingPlans.name }).from(pricingPlans).where(eq(pricingPlans.isDefault, true)).limit(1).then((r) => r[0] ?? null),
      this.db.select().from(referrals).where(eq(referrals.brandApplicationId, id)).limit(1).then((r) => r[0] ?? null),
    ]);
    const current = documents.filter((d) => !d.supersededAt);
    return {
      ...this.present(app),
      pickupZone: zone,
      documents: documents.map((d) => this.kit.presentDocument(d)),
      documentState: this.kit.documentState(OWNER, current),
      events,
      duplicates,
      suggestedCode,
      defaultPlan: plan,
      referral: referral ? { code: referral.code, referrerType: referral.referrerType, referrerId: referral.referrerId, status: referral.status } : null,
    };
  }

  async reviewDocument(id: string, documentId: string, dto: ReviewDocumentDto, actor: Principal, meta: RequestMetaInfo) {
    await this.db.transaction(async (tx) => {
      const app = await this.lock(tx, id);
      this.assertOpen(app);
      const { before, after } = await this.kit.review(tx, OWNER, id, documentId, dto, actor);
      await this.audit.record(actor, { action: 'brand_application.document_review', entity: 'BrandApplication', entityId: id, before: { type: before.type, status: before.status }, after: { type: after.type, status: after.status, note: after.reviewNote } }, meta, tx);
    });
    return this.detail(id);
  }

  async addNote(id: string, body: string, actor: Principal, meta: RequestMetaInfo) {
    await this.load(id);
    await this.db.transaction(async (tx) => {
      await this.kit.addEvent(tx, OWNER, id, { kind: 'NOTE', body, internal: true, author: actor });
      await this.audit.record(actor, { action: 'brand_application.note', entity: 'BrandApplication', entityId: id, after: { body } }, meta, tx);
    });
    return this.detail(id);
  }

  async requestChanges(id: string, reason: string, actor: Principal, meta: RequestMetaInfo) {
    const app = await this.decide(id, ['SUBMITTED'], 'CHANGES_REQUESTED', reason, actor, meta);
    await this.tellApplicant(app, 'CHANGES_REQUESTED', reason);
    return this.detail(id);
  }

  async reject(id: string, reason: string, actor: Principal, meta: RequestMetaInfo) {
    const app = await this.decide(id, BRAND_OPEN_STATUSES, 'REJECTED', reason, actor, meta);
    await this.tellApplicant(app, 'REJECTED', reason);
    return this.detail(id);
  }

  /**
   * Creates the brand + owner + default pickup location through BrandsService
   * (default pricing plan unless one is chosen) and welcomes the owner.
   * The application is claimed first and released again if the brand cannot be
   * created, so two approvals can never create two brands.
   */
  async approve(id: string, dto: ApproveBrandApplicationDto, actor: Principal, meta: RequestMetaInfo) {
    const app = await this.load(id);
    // A crash between the claim and the brand creation leaves APPROVED without a brand: approving again finishes it.
    const retry = app.status === 'APPROVED' && !app.brandId;
    if (app.status !== 'SUBMITTED' && !retry) {
      throw new DomainError('INVALID_APPLICATION_STATUS', `Application is ${app.status}; only submitted applications can be approved`, HttpStatus.CONFLICT);
    }
    const state = this.kit.documentState(OWNER, await this.kit.currentDocuments(OWNER, id));
    if (!state.allAccepted) {
      throw new DomainError('DOCUMENTS_NOT_ACCEPTED', 'Accept every required document before approving', HttpStatus.UNPROCESSABLE_ENTITY, { missing: state.missing, rejected: state.rejected });
    }
    const code = dto.code ? dto.code.toUpperCase() : await this.generateCode(this.db, app.businessName);

    if (!retry) {
      const [claim] = (await this.db
        .update(brandApplications)
        .set({ status: 'APPROVED', reviewedById: principalUserId(actor), reviewedAt: new Date(), decisionReason: null })
        .where(and(eq(brandApplications.id, id), eq(brandApplications.status, 'SUBMITTED')))) as unknown as [{ affectedRows: number }];
      if (!claim.affectedRows) throw new DomainError('INVALID_APPLICATION_STATUS', 'Someone else already decided this application', HttpStatus.CONFLICT);
    }

    let created: Awaited<ReturnType<BrandsService['create']>>;
    try {
      created = await this.brandsService.create(
        {
          code, name: app.businessName, phone: app.phone, email: app.email, status: 'ACTIVE', pricingPlanId: dto.pricingPlanId,
          commercialRegNo: app.commercialRegNo ?? undefined, taxId: app.taxNumber ?? undefined,
          industry: BUSINESS_TYPE_LABEL[app.businessType as BusinessType] ?? app.businessType,
          notes: `Self-signup application ${app.code}`,
          owner: { name: app.ownerName, phone: app.phone, email: app.email, locale: app.locale },
          location: { name: app.businessName.slice(0, 120), addressLine: app.pickupAddress, zoneId: app.pickupZoneId, isDefault: true },
        },
        actor,
        meta,
        { ownerPasswordHash: app.passwordHash },
      );
    } catch (err) {
      await this.db.update(brandApplications).set({ status: 'SUBMITTED', reviewedById: null, reviewedAt: null }).where(and(eq(brandApplications.id, id), eq(brandApplications.status, 'APPROVED')));
      throw err;
    }

    await this.db.transaction(async (tx) => {
      await tx.update(brandApplications).set({ brandId: created.brand.id }).where(eq(brandApplications.id, id));
      await this.kit.addEvent(tx, OWNER, id, { kind: 'STATUS', fromStatus: 'SUBMITTED', toStatus: 'APPROVED', author: actor });
      await this.referralsService.markJoined(tx, { brandApplicationId: id, brandId: created.brand.id });
      await this.audit.record(actor, { action: 'brand_application.approve', entity: 'BrandApplication', entityId: id, before: { status: 'SUBMITTED' }, after: { status: 'APPROVED', brandId: created.brand.id, brandCode: created.brand.code } }, meta, tx);
    });

    // Welcome: bell + e-mail for the new owner, and an SMS because they are not signed in yet.
    const link = `${config.appUrl}/login`;
    await this.notifications.notifyBrandOwners(created.brand.id, 'brand_approved', { brand: created.brand.name, link }, { email: true, data: { brandId: created.brand.id } }).catch(() => undefined);
    await this.notifications
      .queue({ channel: 'SMS', to: app.phone, template: 'brand_approved', locale: app.locale, vars: { brand: created.brand.name, link }, data: { brandApplicationId: id } })
      .catch(() => undefined);
    return { application: await this.detail(id), brand: { id: created.brand.id, code: created.brand.code, name: created.brand.name } };
  }

  // ------------------------------------------------------------------ helpers

  private async decide(id: string, from: BrandApplicationStatus[], to: 'CHANGES_REQUESTED' | 'REJECTED', reason: string, actor: Principal, meta: RequestMetaInfo) {
    return this.db.transaction(async (tx) => {
      const app = await this.lock(tx, id);
      if (!from.includes(app.status)) {
        throw new DomainError('INVALID_APPLICATION_STATUS', `Application is ${app.status}; expected ${from.join(' or ')}`, HttpStatus.CONFLICT);
      }
      await tx.update(brandApplications).set({ status: to, decisionReason: reason.trim(), reviewedById: principalUserId(actor), reviewedAt: new Date() }).where(eq(brandApplications.id, id));
      await this.kit.addEvent(tx, OWNER, id, { kind: 'STATUS', fromStatus: app.status, toStatus: to, body: reason, author: actor });
      if (to === 'REJECTED') await this.referralsService.voidFor(tx, { brandApplicationId: id }, 'Application rejected');
      await this.audit.record(actor, { action: to === 'REJECTED' ? 'brand_application.reject' : 'brand_application.request_changes', entity: 'BrandApplication', entityId: id, before: { status: app.status }, after: { status: to, reason } }, meta, tx);
      return app;
    });
  }

  private async tellApplicant(app: AppRow, status: 'CHANGES_REQUESTED' | 'REJECTED', note: string) {
    await this.notifications
      .queue({
        channel: 'SMS', to: app.phone, template: 'application_update', locale: app.locale,
        vars: { code: app.code, status: BRAND_STATUS_PHRASE[status][app.locale], note: note.trim().slice(0, 160), link: applicationStatusUrl('brand') },
        data: { brandApplicationId: app.id },
      })
      .catch(() => undefined);
  }

  private async notifyStaff(app: AppRow) {
    await this.notifications
      .notifyRoles(['SUPER_ADMIN', 'OPS_MANAGER'], 'brand_application_new', { code: app.code, name: app.businessName }, { data: { brandApplicationId: app.id, link: `/ops/growth/applications?open=${app.id}` } })
      .catch(() => undefined);
  }

  /** A phone / e-mail / tax number may belong to one account or one open application only. */
  private async assertNoDuplicate(v: { phone?: string; email?: string; taxNumber?: string | null }, exceptApplicationId?: string) {
    if (v.phone) {
      const [u] = await this.db.select({ id: users.id }).from(users).where(eq(users.phone, v.phone)).limit(1);
      if (u) throw new DomainError('PHONE_TAKEN', 'This phone number already has an account. Sign in instead.', HttpStatus.CONFLICT);
    }
    if (v.email) {
      const [u] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, v.email)).limit(1);
      const [b] = u ? [u] : await this.db.select({ id: brands.id }).from(brands).where(eq(brands.email, v.email)).limit(1);
      if (b) throw new DomainError('EMAIL_TAKEN', 'This e-mail already has an account', HttpStatus.CONFLICT);
    }
    if (v.taxNumber) {
      const [b] = await this.db.select({ id: brands.id }).from(brands).where(eq(brands.taxId, v.taxNumber)).limit(1);
      if (b) throw new DomainError('TAX_NUMBER_TAKEN', 'A brand with this tax number is already registered', HttpStatus.CONFLICT);
    }
    const same = [
      v.phone ? eq(brandApplications.phone, v.phone) : undefined,
      v.email ? eq(brandApplications.email, v.email) : undefined,
      v.taxNumber ? eq(brandApplications.taxNumber, v.taxNumber) : undefined,
    ].filter((c): c is SQL => !!c);
    if (!same.length) return;
    const [open] = await this.db
      .select({ id: brandApplications.id, phone: brandApplications.phone, email: brandApplications.email })
      .from(brandApplications)
      .where(and(or(...same), inArray(brandApplications.status, BRAND_OPEN_STATUSES), exceptApplicationId ? ne(brandApplications.id, exceptApplicationId) : undefined))
      .limit(1);
    if (open) {
      const field = v.phone && open.phone === v.phone ? 'phone' : v.email && open.email === v.email ? 'email' : 'taxNumber';
      throw new DomainError('APPLICATION_EXISTS', 'There is already an open application with these details. Sign in to it to see its status.', HttpStatus.CONFLICT, { field });
    }
  }

  /** Review hints for Ops: other applications and existing brands that share a detail with this one. */
  private async duplicates(app: AppRow) {
    const sameApp = [eq(brandApplications.phone, app.phone), eq(brandApplications.email, app.email)];
    if (app.taxNumber) sameApp.push(eq(brandApplications.taxNumber, app.taxNumber));
    if (app.commercialRegNo) sameApp.push(eq(brandApplications.commercialRegNo, app.commercialRegNo));
    const sameBrand = [eq(brands.phone, app.phone), eq(brands.email, app.email)];
    if (app.taxNumber) sameBrand.push(eq(brands.taxId, app.taxNumber));
    if (app.commercialRegNo) sameBrand.push(eq(brands.commercialRegNo, app.commercialRegNo));
    const [apps, brandRows] = await Promise.all([
      this.db.select().from(brandApplications).where(and(or(...sameApp), ne(brandApplications.id, app.id))).orderBy(desc(brandApplications.createdAt)).limit(10),
      this.db.select().from(brands).where(and(or(...sameBrand), app.brandId ? ne(brands.id, app.brandId) : undefined)).limit(10),
    ]);
    const fields = (o: { phone: string | null; email: string | null; tax: string | null; reg: string | null }) =>
      [o.phone === app.phone && 'phone', o.email === app.email && 'email', app.taxNumber && o.tax === app.taxNumber && 'taxNumber', app.commercialRegNo && o.reg === app.commercialRegNo && 'commercialRegNo'].filter(Boolean) as string[];
    return [
      ...apps.map((a) => ({ kind: 'APPLICATION' as const, id: a.id, code: a.code, name: a.businessName, status: a.status as string, fields: fields({ phone: a.phone, email: a.email, tax: a.taxNumber, reg: a.commercialRegNo }) })),
      ...brandRows.map((b) => ({ kind: 'BRAND' as const, id: b.id, code: b.code, name: b.name, status: b.status as string, fields: fields({ phone: b.phone, email: b.email, tax: b.taxId, reg: b.commercialRegNo }) })),
    ];
  }

  private async applicantView(app: AppRow) {
    const [docs, zone, events] = await Promise.all([this.kit.currentDocuments(OWNER, app.id), this.zone(app.pickupZoneId), this.kit.events(OWNER, app.id, { forApplicant: true })]);
    const state = this.kit.documentState(OWNER, docs);
    return {
      id: app.id, code: app.code, status: app.status, businessName: app.businessName, ownerName: app.ownerName, phone: app.phone, email: app.email,
      businessType: app.businessType, monthlyOrders: app.monthlyOrders, pickupAddress: app.pickupAddress, pickupZone: zone,
      commercialRegNo: app.commercialRegNo, taxNumber: app.taxNumber, decisionReason: app.status === 'CHANGES_REQUESTED' || app.status === 'REJECTED' ? app.decisionReason : null,
      estimate: app.estimate, submittedAt: app.submittedAt, createdAt: app.createdAt,
      documents: docs.map((d) => this.kit.presentDocument(d)),
      requiredDocuments: state.required, missingDocuments: state.missing, rejectedDocuments: state.rejected,
      canEdit: app.status === 'CHANGES_REQUESTED',
      canUpload: BRAND_OPEN_STATUSES.includes(app.status),
      canResubmit: app.status === 'CHANGES_REQUESTED' && !state.missing.length && !state.rejected.length,
      events,
    };
  }

  private present(app: AppRow) {
    const { passwordHash: _hash, ...rest } = app;
    void _hash;
    return rest;
  }

  private assertOpen(app: AppRow) {
    if (!BRAND_OPEN_STATUSES.includes(app.status)) throw new DomainError('APPLICATION_CLOSED', `This application is already ${app.status}`, HttpStatus.CONFLICT);
  }

  private async load(id: string, db: DbOrTx = this.db): Promise<AppRow> {
    const [row] = await db.select().from(brandApplications).where(eq(brandApplications.id, id)).limit(1);
    if (!row) throw notFound('Application', id);
    return row;
  }

  private async lock(tx: DbOrTx, id: string): Promise<AppRow> {
    const [row] = await tx.select().from(brandApplications).where(eq(brandApplications.id, id)).for('update').limit(1);
    if (!row) throw notFound('Application', id);
    return row;
  }

  private phone(raw: string): string {
    const p = normalizeEgyptPhone(raw);
    if (!p) throw new DomainError('INVALID_PHONE', 'Enter a valid Egyptian mobile number', HttpStatus.BAD_REQUEST);
    return p;
  }

  /** Tax numbers are compared without dashes. */
  private tax(raw: string | undefined): string | null {
    const digits = raw?.replace(/\D/g, '') ?? '';
    return digits || null;
  }

  private async zone(zoneId: string) {
    const [z] = await this.db.select({ id: zones.id, code: zones.code, nameEn: zones.nameEn, nameAr: zones.nameAr }).from(zones).where(eq(zones.id, zoneId)).limit(1);
    return z ?? null;
  }

  private async assertZone(zoneId: string) {
    const [z] = await this.db.select({ id: zones.id, isActive: zones.isActive }).from(zones).where(eq(zones.id, zoneId)).limit(1);
    if (!z) throw new DomainError('INVALID_ZONE', 'Zone not found', HttpStatus.BAD_REQUEST);
    if (!z.isActive) throw new DomainError('INVALID_ZONE', 'This zone is not served right now', HttpStatus.BAD_REQUEST);
  }

  /** Same rule as BrandsService: NILE THREADS → NILETHRE, then NILETHRE2 … (Arabic-only names start from BR). */
  private async generateCode(db: DbOrTx, name: string): Promise<string> {
    const latin = name.normalize('NFKD').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const base = (latin.length >= 2 ? latin : `BR${latin}`).slice(0, 8);
    const taken = new Set((await db.select({ code: brands.code }).from(brands).where(like(brands.code, `${likeEscape(base)}%`))).map((r) => r.code));
    if (!taken.has(base)) return base;
    for (let i = 2; i < 10_000; i++) {
      const candidate = `${base}${i}`.slice(-12);
      if (!taken.has(candidate)) return candidate;
    }
    throw new DomainError('BRAND_CODE_TAKEN', 'Could not generate a brand code', HttpStatus.CONFLICT);
  }
}

function pickKeys<T extends object>(row: T, keys: string[]): Partial<T> {
  return Object.fromEntries(keys.map((k) => [k, (row as Record<string, unknown>)[k]])) as Partial<T>;
}
