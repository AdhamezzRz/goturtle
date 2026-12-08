import { HttpStatus, Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { couriers, heroApplications, trainingAttempts, trainingModules, trainingProgress, trainingQuestions, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import type { Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { SettingsService } from '../settings/settings.service';
import type {
  ListAttemptsQuery, SubmitAttemptDto, TrainingModuleDto, TrainingQuestionDto, UpdateTrainingModuleDto, UpdateTrainingQuestionDto,
} from './growth.dto';

/** Who is learning: a hero applicant (before activation) or a hero. */
export type Learner = { heroApplicationId: string } | { courierId: string };

type QuestionRow = typeof trainingQuestions.$inferSelect;

const isCourier = (l: Learner): l is { courierId: string } => 'courierId' in l;

/**
 * Hero training: short modules written in Ops plus one quiz drawn at random
 * from the question bank. A learner reads every module, then takes the quiz;
 * the pass mark and the number of questions come from Settings → Growth.
 * Every attempt is stored with its answers and score.
 */
@Injectable()
export class TrainingService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private learnerIs(l: Learner, t: { courierId: typeof trainingAttempts.courierId | typeof trainingProgress.courierId; heroApplicationId: typeof trainingAttempts.heroApplicationId | typeof trainingProgress.heroApplicationId }): SQL {
    return isCourier(l) ? eq(t.courierId, l.courierId) : eq(t.heroApplicationId, l.heroApplicationId);
  }

  // ------------------------------------------------------------------ learner

  /** Modules with what the learner finished, and where they stand with the quiz. */
  async overview(l: Learner) {
    const growth = await this.settings.get('growth');
    const [modules, done, attempts, [{ n: bank }]] = await Promise.all([
      this.db.select().from(trainingModules).where(eq(trainingModules.isActive, true)).orderBy(asc(trainingModules.sortOrder), asc(trainingModules.createdAt)),
      this.db.select({ moduleId: trainingProgress.moduleId }).from(trainingProgress).where(this.learnerIs(l, trainingProgress)),
      this.db.select().from(trainingAttempts).where(and(this.learnerIs(l, trainingAttempts), isNotNull(trainingAttempts.submittedAt))).orderBy(desc(trainingAttempts.submittedAt)).limit(20),
      this.db.select({ n: count() }).from(trainingQuestions).where(eq(trainingQuestions.isActive, true)),
    ]);
    const doneIds = new Set(done.map((d) => d.moduleId));
    const allRead = modules.every((m) => doneIds.has(m.id));
    const best = attempts.reduce((m, a) => Math.max(m, a.scorePct), 0);
    return {
      required: growth.trainingRequired,
      passMarkPct: growth.trainingPassMarkPct,
      questionsPerAttempt: Math.min(growth.trainingQuestionsPerAttempt, Number(bank)),
      modules: modules.map((m) => ({ id: m.id, titleAr: m.titleAr, titleEn: m.titleEn, bodyAr: m.bodyAr, bodyEn: m.bodyEn, videoUrl: m.videoUrl, completed: doneIds.has(m.id) })),
      quiz: {
        available: Number(bank) > 0,
        unlocked: allRead && Number(bank) > 0,
        passed: attempts.some((a) => a.passed),
        bestScorePct: best,
        attemptsCount: attempts.length,
        lastAttempt: attempts[0] ? { id: attempts[0].id, scorePct: attempts[0].scorePct, passed: attempts[0].passed, submittedAt: attempts[0].submittedAt } : null,
      },
    };
  }

  /** Marks a module as read (idempotent). */
  async completeModule(l: Learner, moduleId: string) {
    const [m] = await this.db.select({ id: trainingModules.id }).from(trainingModules).where(and(eq(trainingModules.id, moduleId), eq(trainingModules.isActive, true))).limit(1);
    if (!m) throw notFound('Training module', moduleId);
    const [seen] = await this.db.select({ id: trainingProgress.id }).from(trainingProgress).where(and(this.learnerIs(l, trainingProgress), eq(trainingProgress.moduleId, moduleId))).limit(1);
    if (!seen) {
      await this.db
        .insert(trainingProgress)
        .values({ moduleId, courierId: isCourier(l) ? l.courierId : null, heroApplicationId: isCourier(l) ? null : l.heroApplicationId })
        .catch(() => undefined); // a double tap races on the unique key: already recorded
    }
    return this.overview(l);
  }

  /** Starts (or resumes) a quiz attempt. The questions never include the right answer. */
  async startAttempt(l: Learner) {
    const growth = await this.settings.get('growth');
    const [open] = await this.db.select().from(trainingAttempts).where(and(this.learnerIs(l, trainingAttempts), isNull(trainingAttempts.submittedAt))).orderBy(desc(trainingAttempts.createdAt)).limit(1);
    if (open) {
      const questions = await this.questionsByIds(open.questionIds);
      // Resume only while every question still exists; otherwise draw a fresh set below.
      if (questions.length === open.questionIds.length) return this.presentAttempt(open.id, open.passMarkPct, questions);
      await this.db.delete(trainingAttempts).where(eq(trainingAttempts.id, open.id));
    }
    const [modules, done, bank] = await Promise.all([
      this.db.select({ id: trainingModules.id }).from(trainingModules).where(eq(trainingModules.isActive, true)),
      this.db.select({ moduleId: trainingProgress.moduleId }).from(trainingProgress).where(this.learnerIs(l, trainingProgress)),
      this.db.select().from(trainingQuestions).where(eq(trainingQuestions.isActive, true)),
    ]);
    const doneIds = new Set(done.map((d) => d.moduleId));
    const unread = modules.filter((m) => !doneIds.has(m.id)).length;
    if (unread) throw new DomainError('MODULES_NOT_COMPLETED', `Finish the remaining ${unread} training module(s) before the quiz`, HttpStatus.UNPROCESSABLE_ENTITY, { unread });
    if (!bank.length) throw new DomainError('QUIZ_NOT_READY', 'The quiz has no questions yet', HttpStatus.UNPROCESSABLE_ENTITY);
    const picked = shuffle(bank).slice(0, Math.min(growth.trainingQuestionsPerAttempt, bank.length));
    const [row] = await this.db
      .insert(trainingAttempts)
      .values({
        courierId: isCourier(l) ? l.courierId : null, heroApplicationId: isCourier(l) ? null : l.heroApplicationId,
        questionIds: picked.map((q) => q.id), totalCount: picked.length, passMarkPct: growth.trainingPassMarkPct,
      })
      .$returningId();
    return this.presentAttempt(row.id, growth.trainingPassMarkPct, picked);
  }

  async submitAttempt(l: Learner, attemptId: string, dto: SubmitAttemptDto) {
    const [attempt] = await this.db.select().from(trainingAttempts).where(and(eq(trainingAttempts.id, attemptId), this.learnerIs(l, trainingAttempts))).limit(1);
    if (!attempt) throw notFound('Quiz attempt', attemptId);
    if (attempt.submittedAt) throw new DomainError('ATTEMPT_ALREADY_SUBMITTED', 'This attempt was already submitted', HttpStatus.CONFLICT);
    if (dto.answers.length !== attempt.totalCount) {
      throw new DomainError('ANSWERS_MISMATCH', `Send one answer for each of the ${attempt.totalCount} questions`, HttpStatus.BAD_REQUEST);
    }
    const questions = await this.questionsByIds(attempt.questionIds);
    const byId = new Map(questions.map((q) => [q.id, q]));
    // A question deleted mid-attempt counts as wrong rather than breaking the attempt.
    const review = attempt.questionIds.map((qid, i) => {
      const q = byId.get(qid);
      return { questionId: qid, chosen: dto.answers[i], correctIndex: q?.correctIndex ?? -1, correct: !!q && dto.answers[i] === q.correctIndex };
    });
    const correctCount = review.filter((r) => r.correct).length;
    const scorePct = Math.round((correctCount * 100) / attempt.totalCount);
    const passed = scorePct >= attempt.passMarkPct;
    const [claim] = (await this.db
      .update(trainingAttempts)
      .set({ answers: dto.answers, correctCount, scorePct, passed, submittedAt: new Date() })
      .where(and(eq(trainingAttempts.id, attemptId), isNull(trainingAttempts.submittedAt)))) as unknown as [{ affectedRows: number }];
    if (!claim.affectedRows) throw new DomainError('ATTEMPT_ALREADY_SUBMITTED', 'This attempt was already submitted', HttpStatus.CONFLICT);
    return { attemptId, totalCount: attempt.totalCount, correctCount, scorePct, passMarkPct: attempt.passMarkPct, passed, review };
  }

  async hasPassed(l: Learner, db: DbOrTx = this.db): Promise<boolean> {
    const [row] = await db.select({ id: trainingAttempts.id }).from(trainingAttempts).where(and(this.learnerIs(l, trainingAttempts), eq(trainingAttempts.passed, true))).limit(1);
    return !!row;
  }

  /** Short summary shown on an application (Ops board and applicant status). */
  async summary(l: Learner) {
    const rows = await this.db
      .select({ scorePct: trainingAttempts.scorePct, passed: trainingAttempts.passed, submittedAt: trainingAttempts.submittedAt })
      .from(trainingAttempts)
      .where(and(this.learnerIs(l, trainingAttempts), isNotNull(trainingAttempts.submittedAt)))
      .orderBy(desc(trainingAttempts.submittedAt))
      .limit(50);
    return { attemptsCount: rows.length, passed: rows.some((r) => r.passed), bestScorePct: rows.reduce((m, r) => Math.max(m, r.scorePct), 0), lastAttemptAt: rows[0]?.submittedAt ?? null };
  }

  /** The applicant became a hero: their reading progress and attempts follow them. */
  async linkToCourier(tx: DbOrTx, heroApplicationId: string, courierId: string) {
    await tx.update(trainingAttempts).set({ courierId }).where(eq(trainingAttempts.heroApplicationId, heroApplicationId));
    await tx.update(trainingProgress).set({ courierId }).where(eq(trainingProgress.heroApplicationId, heroApplicationId));
  }

  private async questionsByIds(ids: string[]): Promise<QuestionRow[]> {
    if (!ids.length) return [];
    const rows = await this.db.select().from(trainingQuestions).where(inArray(trainingQuestions.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter((q): q is QuestionRow => !!q);
  }

  private presentAttempt(attemptId: string, passMarkPct: number, questions: QuestionRow[]) {
    return { attemptId, passMarkPct, questions: questions.map((q) => ({ id: q.id, textAr: q.textAr, textEn: q.textEn, options: q.options })) };
  }

  // ------------------------------------------------------------------ Ops: content

  async listModules() {
    const [modules, perModule] = await Promise.all([
      this.db.select().from(trainingModules).orderBy(asc(trainingModules.sortOrder), asc(trainingModules.createdAt)),
      this.db.select({ moduleId: trainingQuestions.moduleId, n: count() }).from(trainingQuestions).groupBy(trainingQuestions.moduleId),
    ]);
    const n = new Map(perModule.map((p) => [p.moduleId, Number(p.n)]));
    return modules.map((m) => ({ ...m, questionsCount: n.get(m.id) ?? 0 }));
  }

  async createModule(dto: TrainingModuleDto, actor: Principal, meta: RequestMetaInfo) {
    const [row] = await this.db
      .insert(trainingModules)
      .values({ titleAr: dto.titleAr.trim(), titleEn: dto.titleEn.trim(), bodyAr: dto.bodyAr, bodyEn: dto.bodyEn, videoUrl: dto.videoUrl || null, sortOrder: dto.sortOrder ?? 0, isActive: dto.isActive ?? true })
      .$returningId();
    await this.audit.record(actor, { action: 'training.module.create', entity: 'TrainingModule', entityId: row.id, after: { titleEn: dto.titleEn, sortOrder: dto.sortOrder ?? 0 } }, meta);
    return this.module(row.id);
  }

  async updateModule(id: string, dto: UpdateTrainingModuleDto, actor: Principal, meta: RequestMetaInfo) {
    const before = await this.module(id);
    const patch: Partial<typeof trainingModules.$inferInsert> = {};
    if (dto.titleAr !== undefined) patch.titleAr = dto.titleAr.trim();
    if (dto.titleEn !== undefined) patch.titleEn = dto.titleEn.trim();
    if (dto.bodyAr !== undefined) patch.bodyAr = dto.bodyAr;
    if (dto.bodyEn !== undefined) patch.bodyEn = dto.bodyEn;
    if (dto.videoUrl !== undefined) patch.videoUrl = dto.videoUrl || null;
    if (dto.sortOrder !== undefined) patch.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;
    if (Object.keys(patch).length) await this.db.update(trainingModules).set(patch).where(eq(trainingModules.id, id));
    await this.audit.record(actor, { action: 'training.module.update', entity: 'TrainingModule', entityId: id, before: { titleEn: before.titleEn, isActive: before.isActive, sortOrder: before.sortOrder }, after: patch }, meta);
    return this.module(id);
  }

  async deleteModule(id: string, actor: Principal, meta: RequestMetaInfo) {
    const before = await this.module(id);
    await this.db.delete(trainingModules).where(eq(trainingModules.id, id));
    await this.audit.record(actor, { action: 'training.module.delete', entity: 'TrainingModule', entityId: id, before: { titleEn: before.titleEn } }, meta);
    return { ok: true };
  }

  private async module(id: string) {
    const [row] = await this.db.select().from(trainingModules).where(eq(trainingModules.id, id)).limit(1);
    if (!row) throw notFound('Training module', id);
    return row;
  }

  async listQuestions() {
    return this.db.select().from(trainingQuestions).orderBy(asc(trainingQuestions.sortOrder), asc(trainingQuestions.createdAt));
  }

  async createQuestion(dto: TrainingQuestionDto, actor: Principal, meta: RequestMetaInfo) {
    this.assertAnswer(dto.options.length, dto.correctIndex);
    if (dto.moduleId) await this.module(dto.moduleId);
    const [row] = await this.db
      .insert(trainingQuestions)
      .values({ moduleId: dto.moduleId ?? null, textAr: dto.textAr.trim(), textEn: dto.textEn.trim(), options: dto.options.map((o) => ({ ar: o.ar.trim(), en: o.en.trim() })), correctIndex: dto.correctIndex, sortOrder: dto.sortOrder ?? 0, isActive: dto.isActive ?? true })
      .$returningId();
    await this.audit.record(actor, { action: 'training.question.create', entity: 'TrainingQuestion', entityId: row.id, after: { textEn: dto.textEn } }, meta);
    return this.question(row.id);
  }

  async updateQuestion(id: string, dto: UpdateTrainingQuestionDto, actor: Principal, meta: RequestMetaInfo) {
    const before = await this.question(id);
    const options = dto.options ?? before.options;
    this.assertAnswer(options.length, dto.correctIndex ?? before.correctIndex);
    if (dto.moduleId) await this.module(dto.moduleId);
    const patch: Partial<typeof trainingQuestions.$inferInsert> = {};
    if (dto.moduleId !== undefined) patch.moduleId = dto.moduleId;
    if (dto.textAr !== undefined) patch.textAr = dto.textAr.trim();
    if (dto.textEn !== undefined) patch.textEn = dto.textEn.trim();
    if (dto.options !== undefined) patch.options = dto.options.map((o) => ({ ar: o.ar.trim(), en: o.en.trim() }));
    if (dto.correctIndex !== undefined) patch.correctIndex = dto.correctIndex;
    if (dto.sortOrder !== undefined) patch.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) patch.isActive = dto.isActive;
    if (Object.keys(patch).length) await this.db.update(trainingQuestions).set(patch).where(eq(trainingQuestions.id, id));
    await this.audit.record(actor, { action: 'training.question.update', entity: 'TrainingQuestion', entityId: id, before: { textEn: before.textEn, isActive: before.isActive }, after: { ...patch, options: undefined } }, meta);
    return this.question(id);
  }

  async deleteQuestion(id: string, actor: Principal, meta: RequestMetaInfo) {
    const before = await this.question(id);
    await this.db.delete(trainingQuestions).where(eq(trainingQuestions.id, id));
    await this.audit.record(actor, { action: 'training.question.delete', entity: 'TrainingQuestion', entityId: id, before: { textEn: before.textEn } }, meta);
    return { ok: true };
  }

  private async question(id: string) {
    const [row] = await this.db.select().from(trainingQuestions).where(eq(trainingQuestions.id, id)).limit(1);
    if (!row) throw notFound('Question', id);
    return row;
  }

  private assertAnswer(optionsCount: number, correctIndex: number) {
    if (correctIndex >= optionsCount) throw new DomainError('INVALID_CORRECT_ANSWER', 'The right answer must be one of the options', HttpStatus.BAD_REQUEST);
  }

  /** Ops report: submitted attempts with who took them. */
  async attempts(q: ListAttemptsQuery) {
    const conds: SQL[] = [isNotNull(trainingAttempts.submittedAt)];
    if (q.passed) conds.push(eq(trainingAttempts.passed, q.passed === 'true'));
    const where = and(...conds);
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({ a: trainingAttempts, heroName: users.name, heroCode: couriers.code, applicantName: heroApplications.name, applicationCode: heroApplications.code })
        .from(trainingAttempts)
        .leftJoin(couriers, eq(couriers.id, trainingAttempts.courierId))
        .leftJoin(users, eq(users.id, couriers.userId))
        .leftJoin(heroApplications, eq(heroApplications.id, trainingAttempts.heroApplicationId))
        .where(where)
        .orderBy(desc(trainingAttempts.submittedAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(trainingAttempts).where(where),
    ]);
    return paginate(
      rows.map((r) => ({
        id: r.a.id, name: r.heroName ?? r.applicantName ?? null, code: r.heroCode ?? r.applicationCode ?? null,
        courierId: r.a.courierId, heroApplicationId: r.a.heroApplicationId,
        totalCount: r.a.totalCount, correctCount: r.a.correctCount, scorePct: r.a.scorePct, passMarkPct: r.a.passMarkPct, passed: r.a.passed, submittedAt: r.a.submittedAt,
      })),
      Number(n),
      q,
    );
  }
}

function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
