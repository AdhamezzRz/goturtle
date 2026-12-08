import { eq } from 'drizzle-orm';
import * as s from '../src/db/schema';
import { EInvoicingService } from '../src/modules/e-invoicing/e-invoicing.service';
import { SandboxSubmitter, type EtaSubmitter } from '../src/modules/e-invoicing/eta-adapters';
import { etaCanonical, etaHash } from '../src/modules/e-invoicing/eta-document';
import type { TestContext } from './helpers';
import { bootTestApp } from './ops-factories';
import { deliveredOrder, feesOf, moneyBrand, moneyHero } from './money-factories';
import { API, resetMoney2, setMoney2 } from './money2-factories';

type Staff = Awaited<ReturnType<TestContext['as']>>;

const ISSUER = {
  etaEnabled: true, etaIssuerTaxId: '100200300', etaIssuerName: 'GoTurtle Logistics S.A.E.', etaActivityCode: '4923', etaBranchId: '0',
  etaBranchGovernate: 'Cairo', etaBranchCity: 'Nasr City', etaBranchStreet: 'Makram Ebeid', etaBranchBuilding: '12',
  etaItemCodes: [{ key: 'shipping', codeType: 'EGS' as const, code: 'EG-100200300-DLV', description: 'Delivery', unitType: 'EA' }],
};

describe('Money v1.2 — ETA e-invoicing (e2e)', () => {
  let t: TestContext;
  let finance: Staff;
  let svc: EInvoicingService;

  beforeAll(async () => {
    t = await bootTestApp();
    finance = await t.as('finance');
    svc = t.app.get(EInvoicingService);
    await resetMoney2(t);
  });
  afterAll(async () => {
    await resetMoney2(t);
    await t.close();
  });

  /** A brand with two delivered orders (priced with their fee breakdown) and an APPROVED settlement. */
  async function approvedSettlement() {
    const brand = await moneyBrand(t);
    const hero = await moneyHero(t);
    for (const cod of [100_000, 40_000]) {
      const o = await deliveredOrder(t, { brandId: brand.id, codCents: cod, courierId: hero.id });
      const q = await feesOf(t, brand.id, { codCents: cod });
      await t.db.update(s.orders).set({ metadata: { pricing: { breakdown: q.breakdown } } }).where(eq(s.orders.id, o.id));
    }
    const gen = await finance.post(`${API}/finance/settlements/generate`).send({ brandId: brand.id });
    const st = gen.body.created[0];
    expect((await finance.post(`${API}/finance/settlements/${st.id}/approve`)).status).toBe(200);
    return { brand, settlement: st as { id: string; code: string; invoiceNumber: string; feesCents: number; vatCents: number } };
  }

  it('serialises documents the ETA canonical way and hashes them with SHA-256', () => {
    const doc = { issuer: { type: 'B', id: '1' }, invoiceLines: [{ a: 1 }, { a: 2.5 }], total: 3, signatures: [{ value: 'x' }] };
    expect(etaCanonical(doc)).toBe('"ISSUER""TYPE""B""ID""1""INVOICELINES""INVOICELINES""A""1""INVOICELINES""A""2.5""TOTAL""3"');
    expect(etaHash(doc)).toMatch(/^[0-9a-f]{64}$/);
    expect(etaHash(doc)).toBe(etaHash({ ...doc, signatures: [] }));
  });

  it('reports what is missing and refuses to issue while switched off', async () => {
    const r = await finance.get(`${API}/e-invoices/readiness`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ enabled: false, ready: false, signer: 'none', adapter: 'sandbox', environment: 'sandbox' });
    expect(r.body.missing).toEqual(expect.arrayContaining(['etaIssuerTaxId', 'etaActivityCode']));
    const { settlement } = await approvedSettlement();
    const res = await finance.post(`${API}/e-invoices/settlements/${settlement.id}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ETA_DISABLED');
  });

  it('issues the invoice of a settlement with one line per fee type, rejects a bad receiver, then validates after the brand fixes its tax profile', async () => {
    await setMoney2(t, ISSUER);
    expect((await finance.get(`${API}/e-invoices/readiness`)).body).toMatchObject({ ready: true, missing: [] });
    const { brand, settlement } = await approvedSettlement();

    const preview = await finance.get(`${API}/e-invoices/settlements/${settlement.id}/lines`);
    expect(preview.body.map((l: { key: string }) => l.key)).toEqual(['shipping', 'cod']);
    expect(preview.body.reduce((a: number, l: { netCents: number }) => a + l.netCents, 0)).toBe(settlement.feesCents - settlement.vatCents);

    const first = await finance.post(`${API}/e-invoices/settlements/${settlement.id}`);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ status: 'REJECTED', documentType: 'I', internalId: settlement.invoiceNumber, adapter: 'sandbox' });
    expect(first.body.validationErrors.map((e: { code: string }) => e.code)).toContain('RECEIVER_ID');
    expect(first.body.netCents + first.body.vatCents).toBe(first.body.totalCents);
    expect(first.body.vatCents).toBe(settlement.vatCents);
    const doc = first.body.document;
    expect(doc).toMatchObject({ documentType: 'I', documentTypeVersion: '1.0', taxpayerActivityCode: '4923', issuer: { id: '100200300', type: 'B' } });
    expect(doc.invoiceLines[0]).toMatchObject({ itemType: 'EGS', itemCode: 'EG-100200300-DLV', internalCode: 'shipping', taxableItems: [{ taxType: 'T1', subType: 'V009', rate: 14 }] });
    expect(first.body.hashHex).toBe(etaHash(doc));

    // Same settlement again: the existing document comes back.
    expect((await finance.post(`${API}/e-invoices/settlements/${settlement.id}`)).body.id).toBe(first.body.id);

    const bad = await brand.owner.put(`${API}/brand/e-invoices/tax-profile`).send({ receiverType: 'B', taxRegistrationNumber: '12345' });
    expect(bad.status).toBe(400);
    const saved = await brand.owner.put(`${API}/brand/e-invoices/tax-profile`).send({
      receiverType: 'B', taxRegistrationNumber: '987654321', legalName: 'Money Brand LLC', governate: 'Cairo', regionCity: 'Heliopolis', street: 'El Merghany', buildingNumber: '7',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.missing).toEqual([]);

    const again = await finance.post(`${API}/e-invoices/${first.body.id}/submit`);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: 'VALID', etaStatus: 'Valid' });
    expect(again.body.etaUuid).toBeTruthy();
    expect(again.body.document.receiver).toMatchObject({ id: '987654321', name: 'Money Brand LLC' });
    const [st] = await t.db.select().from(s.settlements).where(eq(s.settlements.id, settlement.id));
    expect(st.etaInvoiceUuid).toBe(again.body.etaUuid);
    expect((await finance.post(`${API}/e-invoices/${first.body.id}/submit`)).body.code).toBe('NOT_RESUBMITTABLE');

    const file = await finance.get(`${API}/e-invoices/${first.body.id}/download`);
    expect(file.headers['content-disposition']).toContain(`${settlement.invoiceNumber}.json`);
    expect(JSON.parse(file.text).internalID).toBe(settlement.invoiceNumber);

    // Credit notes: partial, then the rest; never more than the invoice.
    const cn = await finance.post(`${API}/e-invoices/${first.body.id}/credit-notes`).send({ reason: 'Two parcels damaged', netCents: 1000 });
    expect(cn.status).toBe(201);
    expect(cn.body).toMatchObject({ documentType: 'C', status: 'VALID', netCents: 1000, vatCents: 140, parentDocumentId: first.body.id, internalId: `${settlement.invoiceNumber}-CN1` });
    expect(cn.body.document.references).toEqual([again.body.etaUuid]);
    const tooMuch = await finance.post(`${API}/e-invoices/${first.body.id}/credit-notes`).send({ reason: 'All of it', netCents: again.body.netCents });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.code).toBe('INVALID_AMOUNT');
    const cancelled = await finance.post(`${API}/e-invoices/${cn.body.id}/cancel`).send({ reason: 'Issued by mistake' });
    expect(cancelled.body).toMatchObject({ status: 'CANCELLED', cancelReason: 'Issued by mistake' });

    // Brand sees its own documents only.
    const mine = await brand.owner.get(`${API}/brand/e-invoices`);
    expect(mine.body.data.map((d: { id: string }) => d.id)).toEqual(expect.arrayContaining([first.body.id, cn.body.id]));
    const other = await moneyBrand(t);
    expect((await other.owner.get(`${API}/brand/e-invoices/${first.body.id}`)).status).toBe(404);
    expect((await other.owner.get(`${API}/brand/e-invoices`)).body.data).toHaveLength(0);
    expect((await (await t.as('dispatcher')).get(`${API}/e-invoices`)).status).toBe(403);
    expect((await brand.owner.get(`${API}/e-invoices`)).status).toBe(403);
    await resetMoney2(t);
  });

  it('retries a failed submission with backoff and succeeds on the next run', async () => {
    await setMoney2(t, ISSUER);
    const { brand, settlement } = await approvedSettlement();
    await brand.owner.put(`${API}/brand/e-invoices/tax-profile`).send({
      receiverType: 'B', taxRegistrationNumber: '555666777', legalName: 'Retry Brand', governate: 'Giza', regionCity: 'Dokki', street: 'Tahrir', buildingNumber: '3',
    });
    const real = svc.submitter;
    const down: EtaSubmitter = { name: 'sandbox', submit: async () => { throw new Error('ETA timeout'); }, status: real.status.bind(real), cancel: real.cancel.bind(real) };
    svc.submitter = down;
    try {
      const res = await finance.post(`${API}/e-invoices/settlements/${settlement.id}`);
      expect(res.body).toMatchObject({ status: 'READY', attempts: 1 });
      expect(res.body.lastError).toContain('ETA timeout');
      expect(new Date(res.body.nextAttemptAt).getTime()).toBeGreaterThan(Date.now());
      svc.submitter = new SandboxSubmitter();
      await svc.runDue(new Date(Date.now() + 3600_000));
      const after = await finance.get(`${API}/e-invoices/${res.body.id}`);
      expect(after.body).toMatchObject({ status: 'VALID', lastError: null });
      const list = await finance.get(`${API}/e-invoices?status=VALID&brandId=${brand.id}`);
      expect(list.body.data.map((d: { id: string }) => d.id)).toContain(res.body.id);
      expect(list.body.counts.VALID).toBeGreaterThan(0);
    } finally {
      svc.submitter = real;
      await resetMoney2(t);
    }
  });

  it('issues the invoice automatically when the settlement is paid', async () => {
    await setMoney2(t, { ...ISSUER, etaAutoIssue: true });
    const { settlement } = await approvedSettlement();
    expect((await finance.post(`${API}/finance/settlements/${settlement.id}/pay`).send({ paymentReference: 'IPN-778899' })).status).toBe(200);
    let doc: { status: string } | undefined;
    for (let i = 0; i < 20 && !doc; i++) {
      await new Promise((r) => setTimeout(r, 100));
      [doc] = await t.db.select().from(s.etaDocuments).where(eq(s.etaDocuments.settlementId, settlement.id));
    }
    expect(doc).toBeDefined();
    expect(['READY', 'REJECTED', 'VALID']).toContain(doc!.status);
    await resetMoney2(t);
  });
});
