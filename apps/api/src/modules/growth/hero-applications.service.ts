import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, like, or, type SQL } from 'drizzle-orm';
import { normalizeEgyptPhone } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { applicationDocuments, couriers, heroApplications, hubs, referrals, trainingAttempts, users, zones } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { OtpService } from '../../core/otp.service';
import { SequenceService } from '../../core/sequence.service';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { groupBy, likeEscape } from '../../db/helpers';
import { CouriersService } from '../couriers/couriers.service';
import { CourierDocumentsService } from '../couriers/courier-documents.service';
import { parseEgyptNationalId } from '../couriers/national-id';
import { NotificationsService } from '../notifications/notifications.service';
import { SettingsService } from '../settings/settings.service';
import { ApplicationKitService } from './application-kit.service';
import { applicationStatusUrl } from './brand-applications.service';
import { ReferralsService } from './referrals.service';
import { TrainingService } from './training.service';
import { HERO_OPEN_STAGES, HERO_PIPELINE, HERO_STAGE_PHRASE, requiredDocs, type HeroApplicationStage } from './growth.constants';
import type {
  ActivateHeroDto, CreateHeroApplicationDto, DocumentInputDto, HeroApplicantLoginDto, ListHeroApplicationsQuery, MoveHeroStageDto, ReviewDocumentDto,
} from './growth.dto';

type AppRow = typeof heroApplications.$inferSelect;
const OWNER = 'HERO' as const;
/** Cards shown per column on the board (the newest); the counts are always complete. */
const BOARD_COLUMN_LIMIT = 100;

/**
 * Hero recruitment ("Deliver with GoTurtle"). Pipeline:
 *
 *   APPLIED → DOCS_CHECKED → INTERVIEW → TRAINING → ACTIVATED
 *                    (any open stage) → REJECTED
 *
 * Activation creates the courier (and its login) through CouriersService and
 * copies the accepted documents to the hero's file. When Settings → Growth
 * requires training, the applicant must have passed the quiz first.
 */
@Injectable()
export class HeroApplicationsService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly otp: OtpService,
    private readonly sequences: SequenceService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly couriersService: CouriersService,
    private readonly courierDocuments: CourierDocumentsService,
    private readonly kit: ApplicationKitService,
    private readonly referralsService: ReferralsService,
    private readonly training: TrainingService,
  ) {}

  // ------------------------------------------------------------------ applicant side

  /** Checked before the OTP is sent. */
  async assertCanApply(phoneRaw: string): Promise<string> {
    const growth = await this.settings.get('growth');
    if (!growth.recruitmentEnabled) throw new DomainError('RECRUITMENT_CLOSED', 'We are not taking new hero applications right now', HttpStatus.FORBIDDEN);
    const phone = this.phone(phoneRaw);
    await this.assertNoDuplicate({ phone });
    return phone;
  }

  /** A phone may ask for a login code only when it has an application. */
  async assertHasApplication(phoneRaw: string): Promise<string> {
    const phone = this.phone(phoneRaw);
    const [app] = await this.db.select({ id: heroApplications.id }).from(heroApplications).where(eq(heroApplications.phone, phone)).limit(1);
    if (!app) throw new DomainError('APPLICATION_NOT_FOUND', 'We have no application with this phone number', HttpStatus.NOT_FOUND);
    return phone;
  }

  async submit(dto: CreateHeroApplicationDto, meta: RequestMetaInfo) {
    const phone = await this.assertCanApply(dto.phone);
    if (dto.nationalId && !parseEgyptNationalId(dto.nationalId)) {
      throw new DomainError('INVALID_NATIONAL_ID', 'National ID must be a valid 14-digit Egyptian ID', HttpStatus.BAD_REQUEST);
    }
    await this.assertNoDuplicate({ phone, nationalId: dto.nationalId });
    const zone = await this.zone(dto.zoneId);
    if (!zone || !zone.isActive) throw new DomainError('INVALID_ZONE', 'We do not deliver in this area yet', HttpStatus.BAD_REQUEST);
    const docs = await this.kit.resolveDocuments(OWNER, dto.documents, requiredDocs(OWNER, dto.vehicleType));
    this.kit.assertComplete(OWNER, docs.map((d) => d.type), dto.vehicleType);
    const referralCode = await this.referralsService.acceptCode(dto.referralCode);
    await this.otp.verify(phone, 'LOGIN', dto.otp);

    const created = await this.db.transaction(async (tx) => {
      const code = await this.sequences.code('HA', 'hero_application', 6, tx);
      const [row] = await tx
        .insert(heroApplications)
        .values({ code, stage: 'APPLIED', name: dto.name.trim(), phone, zoneId: dto.zoneId, vehicleType: dto.vehicleType, nationalId: dto.nationalId ?? null, locale: dto.locale ?? 'ar', referralCode })
        .$returningId();
      await this.kit.attach(tx, OWNER, row.id, docs);
      await this.kit.addEvent(tx, OWNER, row.id, { kind: 'STATUS', toStatus: 'APPLIED' });
      if (referralCode) await this.referralsService.createPending(tx, { code: referralCode, refereeType: 'COURIER', refereeName: dto.name, heroApplicationId: row.id });
      await this.audit.record(null, { action: 'hero_application.submit', entity: 'HeroApplication', entityId: row.id, after: { code, name: dto.name, phone, zoneId: dto.zoneId, vehicleType: dto.vehicleType } }, meta, tx);
      return this.load(row.id, tx);
    });

    await this.notifications
      .queue({ channel: 'SMS', to: phone, template: 'application_received', locale: created.locale, vars: { code: created.code, link: applicationStatusUrl('hero') }, data: { heroApplicationId: created.id } })
      .catch(() => undefined);
    await this.notifications
      .notifyRoles(['SUPER_ADMIN', 'OPS_MANAGER'], 'hero_application_new', { code: created.code, name: created.name, area: zone.nameEn }, { data: { heroApplicationId: created.id, link: `/ops/growth/recruitment?open=${created.id}` } })
      .catch(() => undefined);
    return { token: await this.kit.signToken(OWNER, created.id), application: await this.applicantView(created) };
  }

  /** Phone + SMS code → a session for the applicant's status and training screens. */
  async login(dto: HeroApplicantLoginDto) {
    const phone = this.phone(dto.phone);
    await this.otp.verify(phone, 'LOGIN', dto.otp);
    const [app] = await this.db.select().from(heroApplications).where(eq(heroApplications.phone, phone)).orderBy(desc(heroApplications.createdAt)).limit(1);
    if (!app) throw new DomainError('APPLICATION_NOT_FOUND', 'We have no application with this phone number', HttpStatus.NOT_FOUND);
    return { token: await this.kit.signToken(OWNER, app.id), application: await this.applicantView(app) };
  }

  async mine(applicationId: string) {
    return this.applicantView(await this.load(applicationId));
  }

  async addDocument(applicationId: string, dto: DocumentInputDto, meta: RequestMetaInfo) {
    const app = await this.load(applicationId);
    this.assertOpen(app);
    const docs = await this.kit.resolveDocuments(OWNER, [dto], requiredDocs(OWNER, app.vehicleType), applicationId);
    await this.db.transaction(async (tx) => {
      await this.kit.attach(tx, OWNER, applicationId, docs);
      await this.kit.addEvent(tx, OWNER, applicationId, { kind: 'DOCUMENT', fromStatus: dto.type, toStatus: 'UPLOADED' });
      await this.audit.record(null, { action: 'hero_application.document_upload', entity: 'HeroApplication', entityId: applicationId, after: { type: dto.type } }, meta, tx);
    });
    return this.mine(applicationId);
  }

  /** The training learner behind an applicant session (the applicant must still be in the pipeline). */
  async learner(applicationId: string) {
    const app = await this.load(applicationId);
    if (app.stage === 'REJECTED') throw new DomainError('APPLICATION_CLOSED', 'This application is closed', HttpStatus.CONFLICT);
    return { heroApplicationId: app.id };
  }

  // ------------------------------------------------------------------ Ops pipeline

  /** Kanban data: the open stages with their newest cards, plus totals for every stage. */
  async board(q: { q?: string; zoneId?: string }) {
    const conds: SQL[] = [inArray(heroApplications.stage, HERO_OPEN_STAGES)];
    const search = this.search(q.q);
    if (search) conds.push(search);
    if (q.zoneId) conds.push(eq(heroApplications.zoneId, q.zoneId));
    const [rows, stageCounts] = await Promise.all([
      this.db
        .select({ app: heroApplications, zoneEn: zones.nameEn, zoneAr: zones.nameAr })
        .from(heroApplications)
        .innerJoin(zones, eq(zones.id, heroApplications.zoneId))
        .where(and(...conds))
        .orderBy(desc(heroApplications.stageChangedAt))
        .limit(BOARD_COLUMN_LIMIT * HERO_PIPELINE.length),
      this.db.select({ stage: heroApplications.stage, n: count() }).from(heroApplications).groupBy(heroApplications.stage),
    ]);
    const cards = await this.decorate(rows);
    const byStage = groupBy(cards, (c) => c.stage);
    const counts = Object.fromEntries(stageCounts.map((s) => [s.stage, Number(s.n)])) as Partial<Record<HeroApplicationStage, number>>;
    return {
      columns: HERO_PIPELINE.map((stage) => ({ stage, count: counts[stage] ?? 0, cards: (byStage.get(stage) ?? []).slice(0, BOARD_COLUMN_LIMIT) })),
      counts,
    };
  }

  async list(q: ListHeroApplicationsQuery) {
    const conds: SQL[] = [];
    if (q.stage) conds.push(eq(heroApplications.stage, q.stage));
    if (q.zoneId) conds.push(eq(heroApplications.zoneId, q.zoneId));
    const search = this.search(q.q);
    if (search) conds.push(search);
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({ app: heroApplications, zoneEn: zones.nameEn, zoneAr: zones.nameAr })
        .from(heroApplications)
        .innerJoin(zones, eq(zones.id, heroApplications.zoneId))
        .where(where)
        .orderBy(q.order === 'asc' ? asc(heroApplications.createdAt) : desc(heroApplications.createdAt), desc(heroApplications.id))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(heroApplications).where(where),
    ]);
    return paginate(await this.decorate(rows), Number(n), q);
  }

  async detail(id: string) {
    const app = await this.load(id);
    const [zone, documents, events, training, referral, growth, courier] = await Promise.all([
      this.zone(app.zoneId),
      this.kit.allDocuments(OWNER, id),
      this.kit.events(OWNER, id, { forApplicant: false }),
      this.training.summary({ heroApplicationId: id }),
      this.db.select().from(referrals).where(eq(referrals.heroApplicationId, id)).limit(1).then((r) => r[0] ?? null),
      this.settings.get('growth'),
      app.courierId ? this.db.select({ id: couriers.id, code: couriers.code }).from(couriers).where(eq(couriers.id, app.courierId)).limit(1).then((r) => r[0] ?? null) : null,
    ]);
    const state = this.kit.documentState(OWNER, documents.filter((d) => !d.supersededAt), app.vehicleType);
    return {
      ...app,
      zone: zone ? { id: zone.id, code: zone.code, nameEn: zone.nameEn, nameAr: zone.nameAr, hubId: zone.hubId } : null,
      documents: documents.map((d) => this.kit.presentDocument(d)),
      documentState: state,
      events,
      training: { ...training, required: growth.trainingRequired, passMarkPct: growth.trainingPassMarkPct },
      canActivate: HERO_OPEN_STAGES.includes(app.stage) && state.allAccepted && (!growth.trainingRequired || training.passed),
      referral: referral ? { code: referral.code, referrerType: referral.referrerType, referrerId: referral.referrerId, status: referral.status } : null,
      courier,
    };
  }

  async reviewDocument(id: string, documentId: string, dto: ReviewDocumentDto, actor: Principal, meta: RequestMetaInfo) {
    await this.db.transaction(async (tx) => {
      const app = await this.lock(tx, id);
      this.assertOpen(app);
      const { before, after } = await this.kit.review(tx, OWNER, id, documentId, dto, actor);
      await this.audit.record(actor, { action: 'hero_application.document_review', entity: 'HeroApplication', entityId: id, before: { type: before.type, status: before.status }, after: { type: after.type, status: after.status, note: after.reviewNote } }, meta, tx);
    });
    return this.detail(id);
  }

  async addNote(id: string, body: string, actor: Principal, meta: RequestMetaInfo) {
    await this.load(id);
    await this.db.transaction(async (tx) => {
      await this.kit.addEvent(tx, OWNER, id, { kind: 'NOTE', body, internal: true, author: actor });
      await this.audit.record(actor, { action: 'hero_application.note', entity: 'HeroApplication', entityId: id, after: { body } }, meta, tx);
    });
    return this.detail(id);
  }

  /** Moves a card between the open stages (forwards or back). Past the document check, every document must be accepted. */
  async moveStage(id: string, dto: MoveHeroStageDto, actor: Principal, meta: RequestMetaInfo) {
    const moved = await this.db.transaction(async (tx) => {
      const app = await this.lock(tx, id);
      this.assertOpen(app);
      if (app.stage === dto.stage) throw new DomainError('SAME_STAGE', `The application is already in ${dto.stage}`, HttpStatus.CONFLICT);
      if (HERO_PIPELINE.indexOf(dto.stage) >= HERO_PIPELINE.indexOf('DOCS_CHECKED')) {
        const state = this.kit.documentState(OWNER, await this.kit.currentDocuments(OWNER, id, tx), app.vehicleType);
        if (!state.allAccepted) {
          throw new DomainError('DOCUMENTS_NOT_ACCEPTED', 'Accept every required document before moving the applicant on', HttpStatus.UNPROCESSABLE_ENTITY, { missing: state.missing, rejected: state.rejected });
        }
      }
      const interviewAt = dto.interviewAt ? new Date(dto.interviewAt) : app.interviewAt;
      await tx.update(heroApplications).set({ stage: dto.stage, stageChangedAt: new Date(), interviewAt, reviewedById: principalUserId(actor) }).where(eq(heroApplications.id, id));
      await this.kit.addEvent(tx, OWNER, id, { kind: 'STATUS', fromStatus: app.stage, toStatus: dto.stage, body: dto.note, author: actor });
      await this.audit.record(actor, { action: 'hero_application.stage', entity: 'HeroApplication', entityId: id, before: { stage: app.stage }, after: { stage: dto.stage, note: dto.note ?? null, interviewAt } }, meta, tx);
      return { app, forward: HERO_PIPELINE.indexOf(dto.stage) > HERO_PIPELINE.indexOf(app.stage) };
    });
    // The applicant hears about progress, not about a card being moved back.
    if (moved.forward && dto.stage !== 'APPLIED') await this.tellApplicant(moved.app, dto.stage, dto.note ?? '');
    return this.detail(id);
  }

  async reject(id: string, reason: string, actor: Principal, meta: RequestMetaInfo) {
    const app = await this.db.transaction(async (tx) => {
      const row = await this.lock(tx, id);
      this.assertOpen(row);
      await tx.update(heroApplications).set({ stage: 'REJECTED', stageChangedAt: new Date(), rejectReason: reason.trim(), reviewedById: principalUserId(actor) }).where(eq(heroApplications.id, id));
      await this.kit.addEvent(tx, OWNER, id, { kind: 'STATUS', fromStatus: row.stage, toStatus: 'REJECTED', body: reason, author: actor });
      await this.referralsService.voidFor(tx, { heroApplicationId: id }, 'Application rejected');
      await this.audit.record(actor, { action: 'hero_application.reject', entity: 'HeroApplication', entityId: id, before: { stage: row.stage }, after: { stage: 'REJECTED', reason } }, meta, tx);
      return row;
    });
    await this.tellApplicant(app, 'REJECTED', reason);
    return this.detail(id);
  }

  /**
   * Turns the applicant into an active hero. The application is claimed first
   * and released again if CouriersService refuses (phone or national ID taken …).
   */
  async activate(id: string, dto: ActivateHeroDto, actor: Principal, meta: RequestMetaInfo) {
    const app = await this.load(id);
    const retry = app.stage === 'ACTIVATED' && !app.courierId;
    if (!HERO_OPEN_STAGES.includes(app.stage) && !retry) throw new DomainError('APPLICATION_CLOSED', `This application is already ${app.stage}`, HttpStatus.CONFLICT);
    const docs = await this.kit.currentDocuments(OWNER, id);
    const state = this.kit.documentState(OWNER, docs, app.vehicleType);
    if (!state.allAccepted) {
      throw new DomainError('DOCUMENTS_NOT_ACCEPTED', 'Accept every required document before activating', HttpStatus.UNPROCESSABLE_ENTITY, { missing: state.missing, rejected: state.rejected });
    }
    const growth = await this.settings.get('growth');
    if (growth.trainingRequired && !(await this.training.hasPassed({ heroApplicationId: id }))) {
      throw new DomainError('TRAINING_NOT_PASSED', 'The applicant has to pass the training quiz before activation', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const zone = await this.zone(app.zoneId);
    const previousStage = app.stage;

    if (!retry) {
      const [claim] = (await this.db
        .update(heroApplications)
        .set({ stage: 'ACTIVATED', stageChangedAt: new Date(), reviewedById: principalUserId(actor) })
        .where(and(eq(heroApplications.id, id), eq(heroApplications.stage, previousStage)))) as unknown as [{ affectedRows: number }];
      if (!claim.affectedRows) throw new DomainError('APPLICATION_CLOSED', 'Someone else already decided this application', HttpStatus.CONFLICT);
    }

    let hero: Awaited<ReturnType<CouriersService['onboard']>>;
    try {
      hero = await this.couriersService.onboard(
        {
          name: app.name, phone: app.phone, locale: app.locale, employmentType: dto.employmentType, vehicleType: app.vehicleType,
          nationalId: app.nationalId ?? undefined, homeHubId: dto.homeHubId ?? zone?.hubId ?? undefined, hourlyRateCents: dto.hourlyRateCents,
          zones: [{ zoneId: app.zoneId, isPrimary: true }], activate: true,
        },
        actor,
        meta,
      );
    } catch (err) {
      if (!retry) await this.db.update(heroApplications).set({ stage: previousStage }).where(and(eq(heroApplications.id, id), eq(heroApplications.stage, 'ACTIVATED')));
      throw err;
    }

    await this.db.transaction(async (tx) => {
      await tx.update(heroApplications).set({ courierId: hero.id }).where(eq(heroApplications.id, id));
      await this.kit.addEvent(tx, OWNER, id, { kind: 'STATUS', fromStatus: previousStage, toStatus: 'ACTIVATED', author: actor });
      await this.training.linkToCourier(tx, id, hero.id);
      await this.referralsService.markJoined(tx, { heroApplicationId: id, courierId: hero.id });
      await this.audit.record(actor, { action: 'hero_application.activate', entity: 'HeroApplication', entityId: id, before: { stage: previousStage }, after: { stage: 'ACTIVATED', courierId: hero.id, courierCode: hero.code } }, meta, tx);
    });

    // The checked documents become the hero's documents (already approved).
    for (const d of docs) {
      try {
        const created = await this.courierDocuments.create(hero.id, { type: d.type as never, url: d.url }, actor, meta);
        await this.courierDocuments.review(hero.id, created.id, { status: 'APPROVED', note: `Checked during recruitment (${app.code})` }, actor, meta);
      } catch {
        // The hero exists; a document that could not be copied stays on the application.
      }
    }
    // The login details (phone + temporary password) are sent by CouriersService' invitation.
    return { application: await this.detail(id), courier: { id: hero.id, code: hero.code }, temporaryPassword: hero.temporaryPassword };
  }

  // ------------------------------------------------------------------ helpers

  /** Cards for the board / list: document and training progress loaded in two queries for the whole page. */
  private async decorate(rows: Array<{ app: AppRow; zoneEn: string; zoneAr: string }>) {
    const ids = rows.map((r) => r.app.id);
    const [docs, attempts] = ids.length
      ? await Promise.all([
          this.db
            .select({ applicationId: applicationDocuments.applicationId, type: applicationDocuments.type, status: applicationDocuments.status })
            .from(applicationDocuments)
            .where(and(eq(applicationDocuments.ownerType, OWNER), inArray(applicationDocuments.applicationId, ids), isNull(applicationDocuments.supersededAt))),
          this.db
            .select({ applicationId: trainingAttempts.heroApplicationId, scorePct: trainingAttempts.scorePct, passed: trainingAttempts.passed })
            .from(trainingAttempts)
            .where(and(inArray(trainingAttempts.heroApplicationId, ids), isNotNull(trainingAttempts.submittedAt))),
        ])
      : [[], []];
    const docsBy = groupBy(docs, (d) => d.applicationId);
    const attemptsBy = groupBy(attempts, (a) => a.applicationId);
    return rows.map((r) => {
      const required = requiredDocs(OWNER, r.app.vehicleType);
      const mine = (docsBy.get(r.app.id) ?? []).filter((d) => required.includes(d.type));
      const tries = attemptsBy.get(r.app.id) ?? [];
      return {
        id: r.app.id, code: r.app.code, stage: r.app.stage, name: r.app.name, phone: r.app.phone, vehicleType: r.app.vehicleType,
        zone: { id: r.app.zoneId, nameEn: r.zoneEn, nameAr: r.zoneAr },
        interviewAt: r.app.interviewAt, stageChangedAt: r.app.stageChangedAt, createdAt: r.app.createdAt, courierId: r.app.courierId, referralCode: r.app.referralCode,
        documents: {
          required: required.length,
          accepted: required.filter((t) => mine.some((d) => d.type === t && d.status === 'ACCEPTED')).length,
          rejected: required.filter((t) => mine.some((d) => d.type === t && d.status === 'REJECTED')).length,
          missing: required.filter((t) => !mine.some((d) => d.type === t)).length,
        },
        training: { passed: tries.some((a) => a.passed), bestScorePct: tries.reduce((m, a) => Math.max(m, a.scorePct), 0), attemptsCount: tries.length },
      };
    });
  }

  private async applicantView(app: AppRow) {
    const [docs, zone, events, training, growth] = await Promise.all([
      this.kit.currentDocuments(OWNER, app.id),
      this.zone(app.zoneId),
      this.kit.events(OWNER, app.id, { forApplicant: true }),
      this.training.summary({ heroApplicationId: app.id }),
      this.settings.get('growth'),
    ]);
    const state = this.kit.documentState(OWNER, docs, app.vehicleType);
    return {
      id: app.id, code: app.code, stage: app.stage, name: app.name, phone: app.phone, vehicleType: app.vehicleType,
      zone: zone ? { id: zone.id, nameEn: zone.nameEn, nameAr: zone.nameAr } : null,
      interviewAt: app.interviewAt, rejectReason: app.stage === 'REJECTED' ? app.rejectReason : null, createdAt: app.createdAt,
      documents: docs.map((d) => this.kit.presentDocument(d)),
      requiredDocuments: state.required, missingDocuments: state.missing, rejectedDocuments: state.rejected,
      canUpload: HERO_OPEN_STAGES.includes(app.stage),
      training: { required: growth.trainingRequired, passed: training.passed, bestScorePct: training.bestScorePct, attemptsCount: training.attemptsCount },
      events,
    };
  }

  private async tellApplicant(app: AppRow, stage: Exclude<HeroApplicationStage, 'APPLIED'>, note: string) {
    await this.notifications
      .queue({
        channel: 'SMS', to: app.phone, template: 'application_update', locale: app.locale,
        vars: { code: app.code, status: HERO_STAGE_PHRASE[stage][app.locale], note: note.trim().slice(0, 160), link: applicationStatusUrl('hero') },
        data: { heroApplicationId: app.id },
      })
      .catch(() => undefined);
  }

  private async assertNoDuplicate(v: { phone?: string; nationalId?: string }) {
    if (v.phone) {
      const [u] = await this.db.select({ id: users.id }).from(users).where(eq(users.phone, v.phone)).limit(1);
      if (u) throw new DomainError('PHONE_TAKEN', 'This phone number already has an account. Sign in instead.', HttpStatus.CONFLICT);
    }
    if (v.nationalId) {
      const [c] = await this.db.select({ id: couriers.id }).from(couriers).where(eq(couriers.nationalId, v.nationalId)).limit(1);
      if (c) throw new DomainError('NATIONAL_ID_TAKEN', 'A hero with this national ID already exists', HttpStatus.CONFLICT);
    }
    const same = [v.phone ? eq(heroApplications.phone, v.phone) : undefined, v.nationalId ? eq(heroApplications.nationalId, v.nationalId) : undefined].filter((c): c is SQL => !!c);
    if (!same.length) return;
    const [open] = await this.db.select({ id: heroApplications.id }).from(heroApplications).where(and(or(...same), inArray(heroApplications.stage, HERO_OPEN_STAGES))).limit(1);
    if (open) throw new DomainError('APPLICATION_EXISTS', 'You already have an open application. Sign in to it to see its status.', HttpStatus.CONFLICT);
  }

  private search(q: string | undefined): SQL | undefined {
    if (!q?.trim()) return undefined;
    const term = `%${likeEscape(q.trim())}%`;
    const phone = normalizeEgyptPhone(q);
    return or(like(heroApplications.name, term), like(heroApplications.code, term), phone ? eq(heroApplications.phone, phone) : undefined);
  }

  private assertOpen(app: AppRow) {
    if (!HERO_OPEN_STAGES.includes(app.stage)) throw new DomainError('APPLICATION_CLOSED', `This application is already ${app.stage}`, HttpStatus.CONFLICT);
  }

  private async load(id: string, db: DbOrTx = this.db): Promise<AppRow> {
    const [row] = await db.select().from(heroApplications).where(eq(heroApplications.id, id)).limit(1);
    if (!row) throw notFound('Application', id);
    return row;
  }

  private async lock(tx: DbOrTx, id: string): Promise<AppRow> {
    const [row] = await tx.select().from(heroApplications).where(eq(heroApplications.id, id)).for('update').limit(1);
    if (!row) throw notFound('Application', id);
    return row;
  }

  private phone(raw: string): string {
    const p = normalizeEgyptPhone(raw);
    if (!p) throw new DomainError('INVALID_PHONE', 'Enter a valid Egyptian mobile number', HttpStatus.BAD_REQUEST);
    return p;
  }

  private async zone(zoneId: string) {
    const [z] = await this.db
      .select({ id: zones.id, code: zones.code, nameEn: zones.nameEn, nameAr: zones.nameAr, isActive: zones.isActive, hubId: zones.hubId })
      .from(zones)
      .where(eq(zones.id, zoneId))
      .limit(1);
    return z ?? null;
  }

  /** Active hubs for the activation dialog. */
  async hubOptions() {
    return this.db.select({ id: hubs.id, code: hubs.code, name: hubs.name }).from(hubs).where(eq(hubs.isActive, true)).orderBy(asc(hubs.name));
  }
}
