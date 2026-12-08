import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, asc, desc, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { applicationDocuments, applicationEvents, files } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { StorageService, type FilePurpose } from '../../core/storage.service';
import { DomainError, notFound } from '../../common/errors';
import { principalUserId, type Principal } from '../../common/principal';
import { config } from '../../config';
import { SettingsService } from '../settings/settings.service';
import {
  DOCUMENT_MIME, UPLOAD_PURPOSE, requiredDocs,
  type ApplicationDocType, type ApplicationOwnerType,
} from './growth.constants';
import type { DocumentInputDto, ReviewDocumentDto } from './growth.dto';

type DocRow = typeof applicationDocuments.$inferSelect;
type EventRow = typeof applicationEvents.$inferSelect;

export interface EventInput {
  kind: 'STATUS' | 'NOTE' | 'DOCUMENT';
  fromStatus?: string | null;
  toStatus?: string | null;
  body?: string | null;
  internal?: boolean;
  author?: Principal | null;
}

const TOKEN_TTL = '30d';

/**
 * What brand and hero applications share: applicant sessions (a signed token
 * in the X-Applicant-Token header, since applicants have no user account yet),
 * document uploads with type / size checks, document review and the timeline.
 */
@Injectable()
export class ApplicationKitService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly storage: StorageService,
    private readonly settings: SettingsService,
  ) {}

  // ------------------------------------------------------------------ applicant sessions

  signToken(owner: ApplicationOwnerType, applicationId: string): Promise<string> {
    return this.jwt.signAsync({ sub: applicationId, typ: 'applicant', own: owner }, { secret: config.jwt.accessSecret, expiresIn: TOKEN_TTL });
  }

  /** Returns the application id a token was issued for (401 when missing, expired or for the other kind). */
  async verifyToken(owner: ApplicationOwnerType, token: string | undefined): Promise<string> {
    const fail = () => new DomainError('APPLICANT_SESSION_REQUIRED', 'Sign in to your application first', HttpStatus.UNAUTHORIZED);
    if (!token || typeof token !== 'string') throw fail();
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; typ: string; own: string }>(token, { secret: config.jwt.accessSecret });
      if (payload.typ !== 'applicant' || payload.own !== owner || !payload.sub) throw fail();
      return payload.sub;
    } catch {
      throw fail();
    }
  }

  // ------------------------------------------------------------------ uploads

  /** Stores an applicant's scan / photo after checking its type and size. */
  async upload(owner: ApplicationOwnerType, file: { buffer: Buffer; mimetype: string } | undefined) {
    if (!file) throw new DomainError('FILE_REQUIRED', 'Choose a file to upload', HttpStatus.BAD_REQUEST);
    if (!(DOCUMENT_MIME as readonly string[]).includes(file.mimetype)) {
      throw new DomainError('FILE_TYPE', 'Upload a photo (JPG, PNG, WebP) or a PDF', HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    }
    const { maxDocumentMb } = await this.settings.get('growth');
    if (file.buffer.length > maxDocumentMb * 1024 * 1024) {
      throw new DomainError('FILE_TOO_LARGE', `The file is larger than ${maxDocumentMb} MB`, HttpStatus.PAYLOAD_TOO_LARGE, { maxMb: maxDocumentMb });
    }
    // The storage folder is this module's own; StorageService only uses it as a path segment.
    const saved = await this.storage.put(file.buffer, file.mimetype, UPLOAD_PURPOSE[owner] as FilePurpose, null);
    return { url: saved.url, mimeType: saved.mimeType, sizeBytes: saved.sizeBytes };
  }

  // ------------------------------------------------------------------ documents

  /**
   * Checks a submitted document list: every URL must be a file uploaded through
   * the form that no other application uses. Returns one entry per type (the last wins).
   */
  async resolveDocuments(owner: ApplicationOwnerType, docs: DocumentInputDto[], allowed: ApplicationDocType[], exceptApplicationId?: string) {
    const byType = new Map<ApplicationDocType, DocumentInputDto>();
    for (const d of docs) {
      if (!allowed.includes(d.type)) throw new DomainError('DOCUMENT_NOT_NEEDED', `Document ${d.type} is not part of this application`, HttpStatus.BAD_REQUEST);
      byType.set(d.type, d);
    }
    const urls = [...byType.values()].map((d) => d.url);
    if (new Set(urls).size !== urls.length) throw new DomainError('DOCUMENT_REUSED', 'Upload a separate file for each document', HttpStatus.BAD_REQUEST);
    const stored = urls.length ? await this.db.select().from(files).where(inArray(files.url, urls)) : [];
    const used = urls.length
      ? await this.db
          .select({ url: applicationDocuments.url })
          .from(applicationDocuments)
          .where(and(inArray(applicationDocuments.url, urls), exceptApplicationId ? ne(applicationDocuments.applicationId, exceptApplicationId) : undefined))
      : [];
    const out: Array<{ type: ApplicationDocType; url: string; mimeType: string; sizeBytes: number }> = [];
    for (const d of byType.values()) {
      const f = stored.find((s) => s.url === d.url);
      if (!f || f.purpose !== UPLOAD_PURPOSE[owner] || used.some((u) => u.url === d.url)) {
        throw new DomainError('DOCUMENT_NOT_FOUND', `Upload the ${d.type} file again`, HttpStatus.BAD_REQUEST, { type: d.type });
      }
      out.push({ type: d.type, url: d.url, mimeType: f.mimeType, sizeBytes: f.sizeBytes });
    }
    return out;
  }

  assertComplete(owner: ApplicationOwnerType, types: ApplicationDocType[], vehicleType?: string | null) {
    const missing = requiredDocs(owner, vehicleType).filter((t) => !types.includes(t));
    if (missing.length) {
      throw new DomainError('MISSING_DOCUMENTS', `Missing documents: ${missing.join(', ')}`, HttpStatus.BAD_REQUEST, { missing });
    }
  }

  /** Attaches documents; an older file of the same type is kept as history (supersededAt). */
  async attach(tx: DbOrTx, owner: ApplicationOwnerType, applicationId: string, docs: Array<{ type: ApplicationDocType; url: string; mimeType: string; sizeBytes: number }>) {
    if (!docs.length) return;
    await tx
      .update(applicationDocuments)
      .set({ supersededAt: new Date() })
      .where(and(
        eq(applicationDocuments.ownerType, owner), eq(applicationDocuments.applicationId, applicationId),
        inArray(applicationDocuments.type, docs.map((d) => d.type)), isNull(applicationDocuments.supersededAt),
      ));
    await tx.insert(applicationDocuments).values(docs.map((d) => ({ ownerType: owner, applicationId, ...d })));
  }

  /** Current (not superseded) documents, oldest type first. */
  async currentDocuments(owner: ApplicationOwnerType, applicationId: string, db: DbOrTx = this.db): Promise<DocRow[]> {
    return db
      .select()
      .from(applicationDocuments)
      .where(and(eq(applicationDocuments.ownerType, owner), eq(applicationDocuments.applicationId, applicationId), isNull(applicationDocuments.supersededAt)))
      .orderBy(asc(applicationDocuments.createdAt));
  }

  async allDocuments(owner: ApplicationOwnerType, applicationId: string): Promise<DocRow[]> {
    return this.db
      .select()
      .from(applicationDocuments)
      .where(and(eq(applicationDocuments.ownerType, owner), eq(applicationDocuments.applicationId, applicationId)))
      .orderBy(desc(applicationDocuments.createdAt));
  }

  /** What the applicant still has to do about documents. */
  documentState(owner: ApplicationOwnerType, docs: DocRow[], vehicleType?: string | null) {
    const required = requiredDocs(owner, vehicleType);
    const missing = required.filter((t) => !docs.some((d) => d.type === t));
    const rejected = docs.filter((d) => d.status === 'REJECTED' && required.includes(d.type)).map((d) => d.type);
    const allAccepted = required.every((t) => docs.some((d) => d.type === t && d.status === 'ACCEPTED'));
    return { required, missing, rejected, allAccepted };
  }

  /** Staff accepts or rejects one current document (inside the caller's transaction). */
  async review(tx: DbOrTx, owner: ApplicationOwnerType, applicationId: string, documentId: string, dto: ReviewDocumentDto, actor: Principal) {
    const [doc] = await tx
      .select()
      .from(applicationDocuments)
      .where(and(eq(applicationDocuments.id, documentId), eq(applicationDocuments.ownerType, owner), eq(applicationDocuments.applicationId, applicationId)))
      .limit(1);
    if (!doc) throw notFound('Document', documentId);
    if (doc.supersededAt) throw new DomainError('DOCUMENT_SUPERSEDED', 'A newer file replaced this document', HttpStatus.CONFLICT);
    const note = dto.note?.trim() || null;
    if (dto.status === 'REJECTED' && !note) throw new DomainError('NOTE_REQUIRED', 'Tell the applicant why the document is rejected', HttpStatus.BAD_REQUEST);
    await tx
      .update(applicationDocuments)
      .set({ status: dto.status, reviewNote: note, reviewedById: principalUserId(actor), reviewedAt: new Date() })
      .where(eq(applicationDocuments.id, documentId));
    await this.addEvent(tx, owner, applicationId, { kind: 'DOCUMENT', fromStatus: doc.type, toStatus: dto.status, body: note, author: actor });
    return { before: doc, after: { ...doc, status: dto.status, reviewNote: note } };
  }

  presentDocument(d: DocRow) {
    return { id: d.id, type: d.type, url: d.url, mimeType: d.mimeType, sizeBytes: d.sizeBytes, status: d.status, reviewNote: d.reviewNote, reviewedAt: d.reviewedAt, supersededAt: d.supersededAt, createdAt: d.createdAt };
  }

  // ------------------------------------------------------------------ timeline

  async addEvent(tx: DbOrTx, owner: ApplicationOwnerType, applicationId: string, e: EventInput) {
    await tx.insert(applicationEvents).values({
      ownerType: owner, applicationId, kind: e.kind, fromStatus: e.fromStatus ?? null, toStatus: e.toStatus ?? null,
      body: e.body?.trim().slice(0, 2000) || null, internal: e.internal ?? false,
      authorId: principalUserId(e.author ?? null), authorName: e.author ? e.author.name : null,
    });
  }

  /** Newest first. Applicants never see internal notes or staff names. */
  async events(owner: ApplicationOwnerType, applicationId: string, opts: { forApplicant: boolean }) {
    const rows: EventRow[] = await this.db
      .select()
      .from(applicationEvents)
      .where(and(
        eq(applicationEvents.ownerType, owner), eq(applicationEvents.applicationId, applicationId),
        opts.forApplicant ? eq(applicationEvents.internal, false) : undefined,
      ))
      .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
      .limit(200);
    return rows.map((r) => ({
      id: r.id, kind: r.kind, fromStatus: r.fromStatus, toStatus: r.toStatus, body: r.body, createdAt: r.createdAt,
      ...(opts.forApplicant ? {} : { internal: r.internal, authorName: r.authorName }),
    }));
  }
}
