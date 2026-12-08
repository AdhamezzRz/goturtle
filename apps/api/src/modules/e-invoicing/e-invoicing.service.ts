import { HttpStatus, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { and, asc, count, desc, eq, inArray, isNull, like, lte, ne, or, type SQL } from 'drizzle-orm';
import { DomainEvents, type EtaDocumentStatus, type EtaReceiverType } from '@goturtle/shared';
import type { Db, DbOrTx } from '../../db/client';
import { brandTaxProfiles, brands, etaDocuments, orders, settlements, type EtaValidationError } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { JobsService } from '../../core/jobs.service';
import type { SettlementPaidEvent } from '../../core/events';
import { DomainError, notFound } from '../../common/errors';
import { offsetOf, paginate } from '../../common/pagination';
import { principalUserId, type Principal } from '../../common/principal';
import type { RequestMetaInfo } from '../../common/decorators';
import { newId } from '../../db/columns';
import { likeEscape } from '../../db/helpers';
import { SettingsService } from '../settings/settings.service';
import type { Money2Settings } from '../settings/settings.registry';
import { buildEtaDocument, documentTotals, etaCanonical, etaHash, validateEtaDocument, type EtaLineInput, type EtaParty } from './eta-document';
import { etaSignerFromEnv, etaSubmitterFromEnv, type EtaSigner, type EtaSubmitter } from './eta-adapters';
import type { CreditNoteDto, ListEtaDocumentsQuery, TaxProfileDto } from './e-invoicing.dto';

type DocRow = typeof etaDocuments.$inferSelect;

const MAX_ATTEMPTS = 6;
const VAT_BP = 1400;
/** Fee lines as stored on orders by the shared quote(), in invoice order. */
const FEE_LINES: Array<{ key: string; en: string }> = [
  { key: 'shipping', en: 'Delivery service' },
  { key: 'cod', en: 'Cash-on-delivery collection fee' },
  { key: 'weight', en: 'Extra weight fee' },
  { key: 'insurance', en: 'Parcel insurance' },
  { key: 'exchange', en: 'Exchange service fee' },
  { key: 'surcharge', en: 'Peak-day surcharge' },
  { key: 'slot', en: 'Delivery time-slot fee' },
  { key: 'other', en: 'Other delivery services' },
];
const conflict = (code: string, message: string, extra?: Record<string, unknown>) => new DomainError(code, message, HttpStatus.CONFLICT, extra);

/**
 * ETA e-invoicing (v1.2): builds Egyptian Tax Authority v1.0 JSON documents for
 * brand settlements (GoTurtle's delivery fees to the brand) and credit notes,
 * hashes their canonical serialisation, signs them through the signer adapter
 * and submits them through the submission adapter, with retries and status
 * polling in a background job.
 */
@Injectable()
export class EInvoicingService implements OnModuleInit {
  private readonly log = new Logger('EInvoicing');
  signer: EtaSigner = etaSignerFromEnv();
  submitter: EtaSubmitter = etaSubmitterFromEnv();

  constructor(
    @InjectDb() private readonly db: Db,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit() {
    this.jobs.register({ name: 'money2.eta', everySeconds: 120, timeoutSeconds: 90, run: () => this.runDue() });
  }

  // ------------------------------------------------------------------ tax profiles

  async taxProfile(brandId: string) {
    const [brand] = await this.db.select({ id: brands.id, name: brands.name, legalName: brands.legalName, taxId: brands.taxId, email: brands.email }).from(brands).where(eq(brands.id, brandId)).limit(1);
    if (!brand) throw notFound('Brand', brandId);
    const [p] = await this.db.select().from(brandTaxProfiles).where(eq(brandTaxProfiles.brandId, brandId)).limit(1);
    const profile = p ?? {
      brandId, receiverType: 'B' as EtaReceiverType, taxRegistrationNumber: brand.taxId?.replace(/\D/g, '') || null, nationalId: null, legalName: brand.legalName,
      governate: null, regionCity: null, street: null, buildingNumber: null, postalCode: null, email: brand.email, updatedById: null, createdAt: null, updatedAt: null,
    };
    return { ...profile, saved: !!p, brandName: brand.name, missing: this.profileGaps(profile) };
  }

  private profileGaps(p: { receiverType: EtaReceiverType; taxRegistrationNumber: string | null; nationalId: string | null; legalName: string | null; governate: string | null; regionCity: string | null; street: string | null; buildingNumber: string | null }) {
    const gaps: string[] = [];
    if (!p.legalName) gaps.push('legalName');
    if (p.receiverType === 'B') {
      if (!p.taxRegistrationNumber || !/^\d{9}$/.test(p.taxRegistrationNumber)) gaps.push('taxRegistrationNumber');
      for (const k of ['governate', 'regionCity', 'street', 'buildingNumber'] as const) if (!p[k]) gaps.push(k);
    }
    return gaps;
  }

  async saveTaxProfile(brandId: string, dto: TaxProfileDto, p: Principal, meta: RequestMetaInfo) {
    const before = await this.taxProfile(brandId);
    if (dto.receiverType === 'B' && dto.taxRegistrationNumber && !/^\d{9}$/.test(dto.taxRegistrationNumber)) {
      throw new DomainError('INVALID_TAX_ID', 'The tax registration number is 9 digits', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'taxRegistrationNumber' });
    }
    if (dto.receiverType === 'P' && dto.nationalId && !/^\d{14}$/.test(dto.nationalId)) {
      throw new DomainError('INVALID_NATIONAL_ID', 'The national ID is 14 digits', HttpStatus.UNPROCESSABLE_ENTITY, { field: 'nationalId' });
    }
    const values = {
      receiverType: dto.receiverType,
      taxRegistrationNumber: dto.taxRegistrationNumber?.trim() || null,
      nationalId: dto.nationalId?.trim() || null,
      legalName: dto.legalName?.trim() || null,
      governate: dto.governate?.trim() || null,
      regionCity: dto.regionCity?.trim() || null,
      street: dto.street?.trim() || null,
      buildingNumber: dto.buildingNumber?.trim() || null,
      postalCode: dto.postalCode?.trim() || null,
      email: dto.email?.trim() || null,
      updatedById: principalUserId(p),
    };
    await this.db.insert(brandTaxProfiles).values({ brandId, ...values }).onDuplicateKeyUpdate({ set: values });
    await this.audit.record(p, { action: 'brand.tax_profile', entity: 'Brand', entityId: brandId, before, after: values }, meta);
    return this.taxProfile(brandId);
  }

  // ------------------------------------------------------------------ readiness

  /** What is still missing before documents can be submitted (issuer settings, adapters). */
  async readiness() {
    const s = await this.settings.get('money2');
    const missing: string[] = [];
    if (!/^\d{9}$/.test(s.etaIssuerTaxId)) missing.push('etaIssuerTaxId');
    if (!s.etaIssuerName) missing.push('etaIssuerName');
    if (!/^\d{4}$/.test(s.etaActivityCode)) missing.push('etaActivityCode');
    for (const k of ['etaBranchGovernate', 'etaBranchCity', 'etaBranchStreet', 'etaBranchBuilding'] as const) if (!s[k]) missing.push(k);
    const live = this.submitter.name === 'eta';
    return {
      enabled: s.etaEnabled,
      autoIssue: s.etaAutoIssue,
      signer: this.signer.name,
      adapter: this.submitter.name,
      environment: live ? (process.env.ETA_ENV === 'prod' ? 'prod' : 'preprod') : 'sandbox',
      missing,
      warnings: [
        ...(live && this.signer.name === 'none' ? ['UNSIGNED_LIVE'] : []),
        ...(s.etaItemCodes.length ? [] : ['NO_ITEM_CODES']),
      ],
      ready: s.etaEnabled && !missing.length,
    };
  }

  // ------------------------------------------------------------------ building documents

  private issuer(s: Money2Settings): EtaParty {
    return {
      type: 'B', id: s.etaIssuerTaxId, name: s.etaIssuerName,
      address: { branchID: s.etaBranchId || '0', country: 'EG', governate: s.etaBranchGovernate, regionCity: s.etaBranchCity, street: s.etaBranchStreet, buildingNumber: s.etaBranchBuilding },
    };
  }

  private async receiver(brandId: string): Promise<EtaParty> {
    const p = await this.taxProfile(brandId);
    return {
      type: p.receiverType,
      id: (p.receiverType === 'B' ? p.taxRegistrationNumber : p.nationalId) ?? '',
      name: p.legalName || p.brandName,
      address: { country: 'EG', governate: p.governate ?? '', regionCity: p.regionCity ?? '', street: p.street ?? '', buildingNumber: p.buildingNumber ?? '', ...(p.postalCode ? { postalCode: p.postalCode } : {}) },
    };
  }

  /**
   * Fee lines of a settlement, one per fee type (delivery, COD fee, surcharge,
   * time slot …) summed from the pricing breakdown stored on its orders and
   * reconciled to the settlement's net fees.
   */
  async settlementLines(settlementId: string): Promise<EtaLineInput[]> {
    const [s] = await this.db.select().from(settlements).where(eq(settlements.id, settlementId)).limit(1);
    if (!s) throw notFound('Settlement', settlementId);
    const rows = await this.db.select({ metadata: orders.metadata }).from(orders).where(eq(orders.settlementId, settlementId)).limit(20_000);
    const sums = new Map<string, number>();
    for (const r of rows) {
      const breakdown = (r.metadata?.pricing as { breakdown?: Array<{ key: string; cents: number }> } | undefined)?.breakdown ?? [];
      for (const b of breakdown) {
        if (b.key === 'vat' || !b.cents) continue;
        const key = FEE_LINES.some((f) => f.key === b.key) ? b.key : 'other';
        sums.set(key, (sums.get(key) ?? 0) + b.cents);
      }
    }
    const netFees = s.feesCents - s.vatCents;
    const fromOrders = [...sums.values()].reduce((a, b) => a + b, 0);
    const diff = netFees - fromOrders;
    if (diff > 0) sums.set('other', (sums.get('other') ?? 0) + diff);
    if (diff < 0) {
      // Fees were reduced after pricing (returns, waivers): take it off the largest line.
      const [bigKey] = [...sums.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
      if (bigKey) sums.set(bigKey, Math.max(0, (sums.get(bigKey) ?? 0) + diff));
    }
    return FEE_LINES.filter((f) => (sums.get(f.key) ?? 0) > 0).map((f) => ({ key: f.key, description: `${f.en} — ${s.code}`, netCents: sums.get(f.key)!, vatBp: VAT_BP }));
  }

  private finalize(doc: Record<string, unknown>) {
    const hashHex = etaHash(doc);
    return { hashHex, canonical: etaCanonical(doc) };
  }

  /** Creates the e-invoice of a settlement (one live invoice per settlement). */
  async fromSettlement(settlementId: string, p: Principal | null, meta: RequestMetaInfo | null) {
    const s = await this.settings.get('money2');
    if (!s.etaEnabled) throw conflict('ETA_DISABLED', 'E-invoicing is switched off in Settings → Money');
    const [st] = await this.db.select().from(settlements).where(eq(settlements.id, settlementId)).limit(1);
    if (!st) throw notFound('Settlement', settlementId);
    if (!['APPROVED', 'PAID'].includes(st.status)) throw conflict('SETTLEMENT_NOT_FINAL', 'Only approved or paid settlements are invoiced', { status: st.status });
    const [existing] = await this.db.select().from(etaDocuments)
      .where(and(eq(etaDocuments.settlementId, settlementId), eq(etaDocuments.documentType, 'I'), ne(etaDocuments.status, 'CANCELLED'))).limit(1);
    if (existing) return this.detail(existing.id);
    const lines = await this.settlementLines(settlementId);
    if (!lines.length) throw conflict('NOTHING_TO_INVOICE', 'This settlement has no fees to invoice');
    const internalId = st.invoiceNumber ?? st.code;
    const [clash] = await this.db.select({ id: etaDocuments.id }).from(etaDocuments).where(eq(etaDocuments.internalId, internalId)).limit(1);
    const id = newId();
    const issuedAt = new Date();
    const doc = buildEtaDocument({
      issuer: this.issuer(s), receiver: await this.receiver(st.brandId), documentType: 'I', documentVersion: s.etaDocumentVersion, issuedAt,
      activityCode: s.etaActivityCode, internalId: clash ? `${internalId}-R${Date.now().toString(36).toUpperCase()}` : internalId, lines, itemCodes: s.etaItemCodes, salesOrderReference: st.code,
    });
    const totals = documentTotals(lines);
    const { hashHex } = this.finalize(doc);
    await this.db.insert(etaDocuments).values({
      id, internalId: String(doc.internalID), documentType: 'I', status: 'DRAFT', brandId: st.brandId, settlementId, issuedAt, ...totals, document: doc, hashHex,
      nextAttemptAt: new Date(), createdById: p ? principalUserId(p) : null,
    });
    await this.audit.record(p, { action: 'eta.create', entity: 'EtaDocument', entityId: id, after: { settlementId, internalId: doc.internalID, ...totals } }, meta);
    await this.submit(id);
    return this.detail(id);
  }

  /** Credit note against a valid invoice: the full amount, or a partial amount as one adjustment line. */
  async creditNote(id: string, dto: CreditNoteDto, p: Principal, meta: RequestMetaInfo) {
    const s = await this.settings.get('money2');
    const orig = await this.row(id);
    if (orig.documentType !== 'I') throw conflict('NOT_AN_INVOICE', 'Credit notes are issued against invoices');
    if (orig.status !== 'VALID' || !orig.etaUuid) throw conflict('INVOICE_NOT_VALID', 'Only an invoice accepted by the tax authority can be credited', { status: orig.status });
    const credited = await this.db.select({ netCents: etaDocuments.netCents }).from(etaDocuments)
      .where(and(eq(etaDocuments.parentDocumentId, id), eq(etaDocuments.documentType, 'C'), ne(etaDocuments.status, 'CANCELLED')));
    const left = orig.netCents - credited.reduce((a, r) => a + r.netCents, 0);
    const amount = dto.netCents ?? left;
    if (amount <= 0 || amount > left) throw new DomainError('INVALID_AMOUNT', `You can credit up to ${(left / 100).toFixed(2)} EGP before VAT`, HttpStatus.UNPROCESSABLE_ENTITY, { field: 'netCents', leftCents: left });
    const origLines = ((orig.document.invoiceLines as Array<{ internalCode: string; description: string; netTotal: number }>) ?? []);
    const lines: EtaLineInput[] = amount === orig.netCents && !credited.length
      ? origLines.map((l) => ({ key: l.internalCode, description: l.description, netCents: Math.round(l.netTotal * 100), vatBp: VAT_BP }))
      : [{ key: 'other', description: `Credit: ${dto.reason}`.slice(0, 200), netCents: amount, vatBp: VAT_BP }];
    const newDocId = newId();
    const internalId = `${orig.internalId}-CN${credited.length + 1}`;
    const issuedAt = new Date();
    const doc = buildEtaDocument({
      issuer: this.issuer(s), receiver: await this.receiver(orig.brandId), documentType: 'C', documentVersion: s.etaDocumentVersion, issuedAt, activityCode: s.etaActivityCode,
      internalId, lines, itemCodes: s.etaItemCodes, references: [orig.etaUuid], salesOrderReference: String(orig.document.salesOrderReference ?? ''),
    });
    const totals = documentTotals(lines);
    await this.db.insert(etaDocuments).values({
      id: newDocId, internalId, documentType: 'C', status: 'DRAFT', brandId: orig.brandId, settlementId: orig.settlementId, parentDocumentId: id, reason: dto.reason,
      issuedAt, ...totals, document: doc, hashHex: this.finalize(doc).hashHex, nextAttemptAt: new Date(), createdById: principalUserId(p),
    });
    await this.audit.record(p, { action: 'eta.credit_note', entity: 'EtaDocument', entityId: newDocId, after: { parent: id, ...totals, reason: dto.reason } }, meta);
    await this.submit(newDocId);
    return this.detail(newDocId);
  }

  // ------------------------------------------------------------------ signing & submission

  /** DRAFT → READY: hash and sign. A signer failure keeps the document in DRAFT with the error and a retry time. */
  private async prepare(id: string) {
    const d = await this.row(id);
    if (d.status !== 'DRAFT') return;
    const { canonical, hashHex } = this.finalize(d.document);
    try {
      const signature = await this.signer.sign(canonical, hashHex);
      const document = signature ? { ...d.document, signatures: [{ signatureType: 'I', value: signature }] } : d.document;
      await this.db.update(etaDocuments).set({ status: 'READY', document, hashHex, signedBy: this.signer.name, lastError: null, nextAttemptAt: new Date() }).where(eq(etaDocuments.id, id));
    } catch (err) {
      await this.failAttempt(d, `Signing failed: ${(err as Error).message}`);
    }
  }

  private async failAttempt(d: DocRow, message: string) {
    const attempts = d.attempts + 1;
    const giveUp = attempts >= MAX_ATTEMPTS;
    await this.db.update(etaDocuments).set({
      attempts, lastError: message.slice(0, 1000), nextAttemptAt: giveUp ? null : new Date(Date.now() + Math.min(6 * 3600, 60 * 2 ** attempts) * 1000),
    }).where(eq(etaDocuments.id, d.id));
    this.log.warn(`ETA ${d.internalId}: ${message}${giveUp ? ' (giving up — resubmit by hand)' : ''}`);
  }

  /** READY → SUBMITTED → VALID / INVALID / REJECTED. */
  async submit(id: string) {
    const d = await this.row(id);
    if (d.status === 'DRAFT') await this.prepare(id);
    const ready = await this.row(id);
    if (ready.status !== 'READY') return ready;
    try {
      const res = await this.submitter.submit([ready.document]);
      const ok = res.accepted.find((a) => a.internalId === ready.internalId);
      const bad = res.rejected.find((r) => r.internalId === ready.internalId);
      if (ok) {
        const state = await this.submitter.status(ok.uuid).catch(() => ({ status: 'Submitted' }) as { status: string; validationErrors?: EtaValidationError[] });
        await this.applyState(ready, { submissionId: res.submissionId, etaUuid: ok.uuid, longId: ok.longId, submittedAt: new Date() }, state);
      } else if (bad) {
        await this.db.update(etaDocuments).set({
          status: 'REJECTED', submissionId: res.submissionId, adapter: this.submitter.name, attempts: ready.attempts + 1, validationErrors: bad.errors, lastError: bad.errors[0]?.message ?? 'Rejected',
          submittedAt: new Date(), nextAttemptAt: null,
        }).where(eq(etaDocuments.id, id));
      } else {
        throw new Error('The submission did not mention this document');
      }
    } catch (err) {
      await this.failAttempt(ready, `Submission failed: ${(err as Error).message}`);
    }
    return this.row(id);
  }

  private async applyState(d: DocRow, patch: Partial<DocRow>, state: { status: string; validationErrors?: EtaValidationError[] }) {
    const map: Record<string, EtaDocumentStatus> = { Valid: 'VALID', Invalid: 'INVALID', Rejected: 'REJECTED', Cancelled: 'CANCELLED', Submitted: 'SUBMITTED' };
    const status = map[state.status] ?? 'SUBMITTED';
    await this.db.update(etaDocuments).set({
      ...patch, status, etaStatus: state.status, adapter: this.submitter.name, attempts: d.attempts + (patch.submittedAt ? 1 : 0),
      validationErrors: state.validationErrors?.length ? state.validationErrors : null, lastError: status === 'INVALID' ? state.validationErrors?.[0]?.message ?? 'Invalid' : null,
      validatedAt: status === 'VALID' ? new Date() : d.validatedAt,
      // Keep polling while the tax authority is still validating.
      nextAttemptAt: status === 'SUBMITTED' ? new Date(Date.now() + 60_000) : null,
    }).where(eq(etaDocuments.id, d.id));
    const uuid = patch.etaUuid ?? d.etaUuid;
    if (status === 'VALID' && d.documentType === 'I' && d.settlementId && uuid) {
      await this.db.update(settlements).set({ etaInvoiceUuid: uuid }).where(eq(settlements.id, d.settlementId));
    }
  }

  /** Background: sign drafts, submit ready documents, poll submitted ones. Batches of 20. */
  async runDue(now = new Date()): Promise<string> {
    const s = await this.settings.get('money2');
    if (!s.etaEnabled) return 'disabled';
    const due = await this.db.select().from(etaDocuments)
      .where(and(inArray(etaDocuments.status, ['DRAFT', 'READY', 'SUBMITTED']), lte(etaDocuments.nextAttemptAt, now)))
      .orderBy(asc(etaDocuments.nextAttemptAt)).limit(20);
    let done = 0;
    for (const d of due) {
      if (d.status === 'SUBMITTED' && d.etaUuid) {
        const state = await this.submitter.status(d.etaUuid).catch(() => null);
        if (state) await this.applyState(d, {}, state);
        else await this.failAttempt(d, 'Status check failed');
      } else {
        await this.submit(d.id);
      }
      done++;
    }
    return `${done} document(s)`;
  }

  /** Ops: submit now, or resubmit after INVALID / REJECTED / given-up retries (rebuilt from current data). */
  async resubmit(id: string, p: Principal, meta: RequestMetaInfo) {
    const d = await this.row(id);
    if (['VALID', 'CANCELLED', 'SUBMITTED'].includes(d.status)) throw conflict('NOT_RESUBMITTABLE', `A ${d.status.toLowerCase()} document cannot be submitted again`, { status: d.status });
    if (['INVALID', 'REJECTED'].includes(d.status) || d.nextAttemptAt === null) {
      const s = await this.settings.get('money2');
      // Pick up corrected settings / tax profile: same internal ID, fresh issuer and receiver.
      const doc = { ...d.document, issuer: this.issuer(s), receiver: (({ address, type, id: rid, name }) => ({ address, type, id: rid, name }))(await this.receiver(d.brandId)), taxpayerActivityCode: s.etaActivityCode };
      delete (doc as Record<string, unknown>).signatures;
      await this.db.update(etaDocuments).set({ status: 'DRAFT', document: doc, hashHex: etaHash(doc), attempts: 0, validationErrors: null, lastError: null, nextAttemptAt: new Date() }).where(eq(etaDocuments.id, id));
    }
    await this.audit.record(p, { action: 'eta.submit', entity: 'EtaDocument', entityId: id, before: { status: d.status } }, meta);
    await this.submit(id);
    return this.detail(id);
  }

  async cancel(id: string, reason: string, p: Principal, meta: RequestMetaInfo) {
    const d = await this.row(id);
    if (d.status === 'CANCELLED') return this.detail(id);
    if (d.status === 'VALID' && d.etaUuid) {
      const age = Date.now() - (d.validatedAt ?? d.submittedAt ?? d.createdAt).getTime();
      if (age > 7 * 86_400_000) throw conflict('CANCEL_WINDOW_PASSED', 'The tax authority only allows cancelling within 7 days — issue a credit note instead');
      try {
        await this.submitter.cancel(d.etaUuid, reason);
      } catch (err) {
        throw new DomainError('ETA_UNAVAILABLE', `The tax authority did not accept the cancellation: ${(err as Error).message}`, HttpStatus.BAD_GATEWAY);
      }
    } else if (d.status === 'SUBMITTED') {
      throw conflict('NOT_CANCELLABLE', 'Wait until the tax authority has validated the document');
    }
    await this.db.update(etaDocuments).set({ status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason, nextAttemptAt: null }).where(eq(etaDocuments.id, id));
    if (d.documentType === 'I' && d.settlementId) {
      await this.db.update(settlements).set({ etaInvoiceUuid: null }).where(and(eq(settlements.id, d.settlementId), eq(settlements.etaInvoiceUuid, d.etaUuid ?? '')));
    }
    await this.audit.record(p, { action: 'eta.cancel', entity: 'EtaDocument', entityId: id, before: { status: d.status }, after: { status: 'CANCELLED', reason } }, meta);
    return this.detail(id);
  }

  @OnEvent(DomainEvents.SettlementPaid, { async: true })
  async onSettlementPaid(e: SettlementPaidEvent) {
    try {
      const s = await this.settings.get('money2');
      if (!s.etaEnabled || !s.etaAutoIssue) return;
      await this.fromSettlement(e.settlementId, null, null);
    } catch (err) {
      this.log.warn(`Auto e-invoice for settlement ${e.settlementId} failed: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ reading

  private async row(id: string, brandId?: string | null): Promise<DocRow> {
    const [d] = await this.db.select().from(etaDocuments).where(eq(etaDocuments.id, id)).limit(1);
    if (!d || (brandId && d.brandId !== brandId)) throw notFound('E-invoice', id);
    return d;
  }

  async list(q: ListEtaDocumentsQuery, brandId?: string | null) {
    const conds: SQL[] = [];
    if (brandId) conds.push(eq(etaDocuments.brandId, brandId));
    else if (q.brandId) conds.push(eq(etaDocuments.brandId, q.brandId));
    if (q.settlementId) conds.push(eq(etaDocuments.settlementId, q.settlementId));
    if (q.status) conds.push(eq(etaDocuments.status, q.status));
    if (q.documentType) conds.push(eq(etaDocuments.documentType, q.documentType));
    if (q.q) {
      const term = `%${likeEscape(q.q)}%`;
      conds.push(or(like(etaDocuments.internalId, term), like(etaDocuments.etaUuid, term))!);
    }
    const where = conds.length ? and(...conds) : undefined;
    const [rows, [{ n }]] = await Promise.all([
      this.db
        .select({
          id: etaDocuments.id, internalId: etaDocuments.internalId, documentType: etaDocuments.documentType, status: etaDocuments.status, brandId: etaDocuments.brandId,
          brandName: brands.name, settlementId: etaDocuments.settlementId, settlementCode: settlements.code, netCents: etaDocuments.netCents, vatCents: etaDocuments.vatCents,
          totalCents: etaDocuments.totalCents, etaUuid: etaDocuments.etaUuid, attempts: etaDocuments.attempts, lastError: etaDocuments.lastError, issuedAt: etaDocuments.issuedAt,
          submittedAt: etaDocuments.submittedAt, nextAttemptAt: etaDocuments.nextAttemptAt, createdAt: etaDocuments.createdAt,
        })
        .from(etaDocuments)
        .leftJoin(brands, eq(brands.id, etaDocuments.brandId))
        .leftJoin(settlements, eq(settlements.id, etaDocuments.settlementId))
        .where(where)
        .orderBy(desc(etaDocuments.createdAt))
        .limit(q.pageSize)
        .offset(offsetOf(q)),
      this.db.select({ n: count() }).from(etaDocuments).where(where),
    ]);
    const counts = brandId ? null : await this.db.select({ status: etaDocuments.status, n: count() }).from(etaDocuments).groupBy(etaDocuments.status);
    return { ...paginate(rows, Number(n), q), counts: counts && Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }

  async detail(id: string, brandId?: string | null) {
    const d = await this.row(id, brandId);
    const [brand] = await this.db.select({ name: brands.name, code: brands.code }).from(brands).where(eq(brands.id, d.brandId)).limit(1);
    const [st] = d.settlementId ? await this.db.select({ code: settlements.code, status: settlements.status }).from(settlements).where(eq(settlements.id, d.settlementId)).limit(1) : [];
    const related = await this.db.select({ id: etaDocuments.id, internalId: etaDocuments.internalId, documentType: etaDocuments.documentType, status: etaDocuments.status, netCents: etaDocuments.netCents, totalCents: etaDocuments.totalCents })
      .from(etaDocuments).where(or(eq(etaDocuments.parentDocumentId, d.id), d.parentDocumentId ? eq(etaDocuments.id, d.parentDocumentId) : isNull(etaDocuments.id)));
    const publicUrl = d.etaUuid && d.longId && this.submitter.name === 'eta'
      ? `https://${process.env.ETA_ENV === 'prod' ? '' : 'preprod.'}invoicing.eta.gov.eg/print/documents/${d.etaUuid}/share/${d.longId}`
      : null;
    return { ...d, brand: brand ?? null, settlement: st ?? null, related, publicUrl, canonicalLength: etaCanonical(d.document).length };
  }

  async download(id: string, brandId?: string | null) {
    const d = await this.row(id, brandId);
    return { filename: `${d.internalId}.json`, content: JSON.stringify(d.document, null, 2) };
  }
}
