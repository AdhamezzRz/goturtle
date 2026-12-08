import { ForbiddenException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, like, sql } from 'drizzle-orm';
import Papa from 'papaparse';
import type { Db } from '../../db/client';
import { marketLaunchTasks, marketStudies, users } from '../../db/schema';
import { newId } from '../../db/columns';
import { cairoToday, likeEscape } from '../../db/helpers';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { NetworkService } from '../network/network.service';
import { analyzeOrders, type AnalysisNetwork } from './analysis';
import { readOrders, type ParsedOrder } from './columns';
import { readXlsx, XlsxError, type Sheet } from './xlsx';
import { generateTasks, TASK_PHASES } from './tasks';
import type { MarketSummary } from './market.types';
import type { CreateStudyDto, CreateTaskDto, ListStudiesQuery, RenameStudyDto, UpdateTaskDto } from './market.dto';

export const MARKET_MAX_BYTES = 15 * 1024 * 1024;
export const MARKET_MAX_ROWS = 100_000;
export const DEFAULT_CAMPAIGN_DAY_MIN = 200;
export const DEFAULT_DROPS_PER_HERO = 25;

export interface UploadedExport {
  buffer: Buffer;
  originalname: string;
  size: number;
}

type StudyRow = typeof marketStudies.$inferSelect;
type TaskRow = typeof marketLaunchTasks.$inferSelect;

const addDays = (d: string, k: number) => new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10);

/** Turns an uploaded file into sheets (XLSX via the built-in reader, CSV via papaparse). */
export function sheetsFromFile(file: UploadedExport): Sheet[] {
  const name = (file.originalname || '').toLowerCase();
  const isZip = file.buffer.length > 4 && file.buffer.readUInt32LE(0) === 0x04034b50;
  if (name.endsWith('.xlsx') || (isZip && !name.endsWith('.csv'))) {
    try {
      return readXlsx(file.buffer, { maxRows: MARKET_MAX_ROWS + 10 });
    } catch (err) {
      if (err instanceof XlsxError || err instanceof RangeError) {
        throw new DomainError('MARKET_FILE_UNSUPPORTED', `The Excel file could not be read: ${(err as Error).message}`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      throw err;
    }
  }
  if (name.endsWith('.csv') || name.endsWith('.txt')) {
    let text = file.buffer.toString('utf8');
    if (text.includes('�')) text = new TextDecoder('windows-1256').decode(file.buffer); // Arabic Excel "CSV" exports
    text = text.replace(/^﻿/, '');
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' });
    return [{ name: 'CSV', rows: parsed.data.map((r) => r.map((v) => (v === '' ? null : v))) }];
  }
  throw new DomainError('MARKET_FILE_UNSUPPORTED', 'Upload the order export as an Excel .xlsx or a .csv file', HttpStatus.UNPROCESSABLE_ENTITY);
}

/**
 * Market studies: upload an order export, analyse it (aggregates only), keep the
 * study and its launch workflow board. Staff with analytics.read.
 */
@Injectable()
export class MarketService {
  private readonly log = new Logger('Market');

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly network: NetworkService,
    private readonly audit: AuditService,
  ) {}

  private async networkSnapshot(): Promise<AnalysisNetwork> {
    const zones = await this.network.activeZones();
    const hubs = await this.network.listHubs(true);
    return {
      zones: zones.map((z) => ({
        id: z.id, code: z.code, nameEn: z.nameEn, nameAr: z.nameAr, keywords: z.keywords ?? [], centerLat: z.centerLat, centerLng: z.centerLng,
        polygon: z.polygon ?? null, cityCode: z.cityCode ?? null, hubCode: z.hubCode ?? null,
      })),
      hubs: hubs.map((h) => ({ code: h.code, name: h.name, nameAr: h.nameAr ?? null, lat: h.lat, lng: h.lng })),
    };
  }

  /** Parse + analyse without saving (used by create and by the demo). */
  async analyse(file: UploadedExport, opts: { campaignDayMin?: number; dropsPerHero?: number } = {}): Promise<MarketSummary> {
    if (file.size > MARKET_MAX_BYTES) throw new DomainError('MARKET_FILE_TOO_LARGE', 'The file is larger than 15 MB', HttpStatus.PAYLOAD_TOO_LARGE);
    const read = readOrders(sheetsFromFile(file), MARKET_MAX_ROWS);
    return this.analyseOrders(read.orders, {
      fileName: file.originalname || 'export', sheet: read.sheetName, overdueSheet: read.overdueSheetName, skipped: read.skipped, columns: read.columns, ...opts,
    });
  }

  async analyseOrders(orders: ParsedOrder[], o: { fileName: string; sheet: string; overdueSheet: string | null; skipped: number; columns: string[]; campaignDayMin?: number; dropsPerHero?: number }) {
    if (!orders.length) throw new DomainError('MARKET_NO_ORDERS', 'The order sheet has no rows with an order date', HttpStatus.UNPROCESSABLE_ENTITY);
    return analyzeOrders(orders, await this.networkSnapshot(), {
      ...o, campaignDayMin: o.campaignDayMin ?? DEFAULT_CAMPAIGN_DAY_MIN, dropsPerHero: o.dropsPerHero ?? DEFAULT_DROPS_PER_HERO,
    });
  }

  async create(file: UploadedExport | undefined, dto: CreateStudyDto, p: Principal, meta: RequestMetaInfo | null) {
    if (!file?.buffer?.length) throw new DomainError('MARKET_FILE_REQUIRED', 'Attach the order export (.xlsx or .csv) as "file"', HttpStatus.BAD_REQUEST);
    const started = Date.now();
    const summary = await this.analyse(file, { campaignDayMin: dto.campaignDayMin, dropsPerHero: dto.dropsPerHero });
    const id = await this.save(summary, dto.name?.trim() || null, p, meta);
    this.log.log(`study ${id}: ${summary.totals.n} orders analysed in ${Date.now() - started} ms`);
    return this.get(id);
  }

  /** Stores a summary and generates its launch board. Returns the study id. */
  async save(summary: MarketSummary, name: string | null, p: Principal | null, meta: RequestMetaInfo | null): Promise<string> {
    const id = newId();
    const today = cairoToday();
    const userId = principalUserId(p);
    const tasks = generateTasks(summary);
    const studyName = (name || `${summary.source.fileName.replace(/\.[^.]+$/, '')} · ${summary.period.start} – ${summary.period.end}`).slice(0, 160);
    await this.db.transaction(async (tx) => {
      await tx.insert(marketStudies).values({
        id, name: studyName, sourceFileName: summary.source.fileName.slice(0, 255), periodStart: summary.period.start, periodEnd: summary.period.end,
        orderCount: summary.totals.n, status: 'READY', summary: summary as unknown as Record<string, unknown>, createdById: userId,
      });
      if (tasks.length) {
        await tx.insert(marketLaunchTasks).values(tasks.map((t, i) => ({
          id: newId(), studyId: id, phase: t.phase, title: t.title, detail: t.detail, templateKey: t.templateKey, templateParams: t.templateParams,
          ownerRole: t.ownerRole, dueDate: addDays(today, t.dueInDays), status: 'TODO', sort: i, updatedById: userId,
        })));
      }
      await this.audit.record(p, {
        action: 'market.study.create', entity: 'MarketStudy', entityId: id,
        after: { name: studyName, file: summary.source.fileName, orders: summary.totals.n, period: summary.period, recommended: summary.recommendation?.cluster ?? null, tasks: tasks.length },
      }, meta, tx);
    });
    return id;
  }

  async list(q: ListStudiesQuery) {
    const where = q.q ? like(marketStudies.name, `%${likeEscape(q.q)}%`) : undefined;
    const [{ total }] = await this.db.select({ total: count() }).from(marketStudies).where(where);
    const rows = await this.db
      .select({
        id: marketStudies.id, name: marketStudies.name, sourceFileName: marketStudies.sourceFileName, periodStart: marketStudies.periodStart,
        periodEnd: marketStudies.periodEnd, orderCount: marketStudies.orderCount, status: marketStudies.status, createdAt: marketStudies.createdAt,
        createdById: marketStudies.createdById, createdByName: users.name,
      })
      .from(marketStudies)
      .leftJoin(users, eq(users.id, marketStudies.createdById))
      .where(where)
      .orderBy(q.order === 'asc' ? asc(marketStudies.createdAt) : desc(marketStudies.createdAt))
      .limit(q.pageSize)
      .offset(offsetOf(q));
    const ids = rows.map((r) => r.id);
    const progress = ids.length
      ? await this.db
        .select({ studyId: marketLaunchTasks.studyId, total: count(), done: sql<number>`SUM(CASE WHEN ${marketLaunchTasks.status} = 'DONE' THEN 1 ELSE 0 END)` })
        .from(marketLaunchTasks)
        .where(sql`${marketLaunchTasks.studyId} IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)
        .groupBy(marketLaunchTasks.studyId)
      : [];
    const byStudy = new Map(progress.map((p) => [p.studyId, { total: Number(p.total), done: Number(p.done ?? 0) }]));
    return paginate(rows.map((r) => ({ ...r, tasks: byStudy.get(r.id) ?? { total: 0, done: 0 } })), Number(total), q);
  }

  private async study(id: string): Promise<StudyRow> {
    const [row] = await this.db.select().from(marketStudies).where(eq(marketStudies.id, id)).limit(1);
    if (!row) throw notFound('Market study', id);
    return row;
  }

  async tasks(studyId: string): Promise<TaskRow[]> {
    const rows = await this.db.select().from(marketLaunchTasks).where(eq(marketLaunchTasks.studyId, studyId)).orderBy(asc(marketLaunchTasks.sort), asc(marketLaunchTasks.createdAt));
    return rows.sort((a, b) => TASK_PHASES.indexOf(a.phase as never) - TASK_PHASES.indexOf(b.phase as never) || a.sort - b.sort);
  }

  async get(id: string) {
    const s = await this.study(id);
    const [creator] = s.createdById ? await this.db.select({ name: users.name }).from(users).where(eq(users.id, s.createdById)).limit(1) : [];
    return { ...s, createdByName: creator?.name ?? null, tasks: await this.tasks(id) };
  }

  async rename(id: string, dto: RenameStudyDto, p: Principal, meta: RequestMetaInfo) {
    const before = await this.study(id);
    const name = dto.name.trim();
    await this.db.update(marketStudies).set({ name }).where(eq(marketStudies.id, id));
    await this.audit.record(p, { action: 'market.study.rename', entity: 'MarketStudy', entityId: id, before: { name: before.name }, after: { name } }, meta);
    return { id, name };
  }

  async remove(id: string, p: Principal, meta: RequestMetaInfo) {
    const s = await this.study(id);
    const isAdmin = p.kind === 'user' && p.role === 'SUPER_ADMIN';
    if (!isAdmin && principalUserId(p) !== s.createdById) {
      throw new DomainError('MARKET_DELETE_FORBIDDEN', 'Only the person who uploaded this study or a super admin can delete it', HttpStatus.FORBIDDEN);
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(marketLaunchTasks).where(eq(marketLaunchTasks.studyId, id));
      await tx.delete(marketStudies).where(eq(marketStudies.id, id));
      await this.audit.record(p, { action: 'market.study.delete', entity: 'MarketStudy', entityId: id, before: { name: s.name, file: s.sourceFileName, orders: s.orderCount } }, meta, tx);
    });
    return { id, deleted: true };
  }

  async updateTask(studyId: string, taskId: string, dto: UpdateTaskDto, p: Principal, meta: RequestMetaInfo) {
    await this.study(studyId);
    const [task] = await this.db.select().from(marketLaunchTasks).where(and(eq(marketLaunchTasks.id, taskId), eq(marketLaunchTasks.studyId, studyId))).limit(1);
    if (!task) throw notFound('Launch task', taskId);
    const patch: Partial<TaskRow> = {};
    if (dto.status !== undefined) patch.status = dto.status;
    if (dto.ownerRole !== undefined) patch.ownerRole = dto.ownerRole?.trim() || null;
    if (dto.dueDate !== undefined) patch.dueDate = dto.dueDate;
    if (!Object.keys(patch).length) throw new DomainError('VALIDATION', 'Nothing to change: send status, ownerRole or dueDate', HttpStatus.BAD_REQUEST);
    const userId = principalUserId(p);
    await this.db.update(marketLaunchTasks).set({ ...patch, updatedById: userId }).where(eq(marketLaunchTasks.id, taskId));
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof TaskRow]]));
    await this.audit.record(p, { action: 'market.task.update', entity: 'MarketLaunchTask', entityId: taskId, before: { studyId, ...before }, after: { studyId, ...patch } }, meta);
    const [row] = await this.db.select().from(marketLaunchTasks).where(eq(marketLaunchTasks.id, taskId)).limit(1);
    return row;
  }

  async addTask(studyId: string, dto: CreateTaskDto, p: Principal, meta: RequestMetaInfo) {
    await this.study(studyId);
    const [{ max }] = await this.db.select({ max: sql<number>`COALESCE(MAX(${marketLaunchTasks.sort}), -1)` }).from(marketLaunchTasks).where(eq(marketLaunchTasks.studyId, studyId));
    const id = newId();
    const values = {
      id, studyId, phase: dto.phase, title: dto.title.trim(), detail: dto.detail?.trim() || null, templateKey: null, templateParams: null,
      ownerRole: dto.ownerRole?.trim() || null, dueDate: dto.dueDate ?? null, status: 'TODO', sort: Number(max) + 1, updatedById: principalUserId(p),
    };
    await this.db.insert(marketLaunchTasks).values(values);
    await this.audit.record(p, { action: 'market.task.create', entity: 'MarketLaunchTask', entityId: id, after: { studyId, phase: values.phase, title: values.title, dueDate: values.dueDate } }, meta);
    const [row] = await this.db.select().from(marketLaunchTasks).where(eq(marketLaunchTasks.id, id)).limit(1);
    return row;
  }

  /** Brand / hero / customer principals never reach the controller (actors: staff); this is a second fence for services calling in. */
  assertStaff(p: Principal) {
    if (!(p.kind === 'user' && p.actorType === 'STAFF')) throw new ForbiddenException('Staff only');
  }
}
