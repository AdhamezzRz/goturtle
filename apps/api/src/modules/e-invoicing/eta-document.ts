import { createHash } from 'node:crypto';
import type { EtaDocumentType, EtaReceiverType } from '@goturtle/shared';
import type { EtaItemCode } from '../settings/settings.registry';

/**
 * Egyptian Tax Authority (ETA) e-invoice documents, v1.0 JSON layout.
 *
 * Amounts in the document are EGP with up to 5 decimals; we keep piasters
 * everywhere else and convert only here. VAT is ETA tax type T1, sub-type V009
 * (standard rate on services).
 */

export interface EtaParty {
  type: EtaReceiverType;
  id: string;
  name: string;
  address: { branchID?: string; country: string; governate: string; regionCity: string; street: string; buildingNumber: string; postalCode?: string };
}

export interface EtaLineInput {
  key: string;
  description: string;
  netCents: number;
  vatBp: number;
}

export interface EtaBuildInput {
  issuer: EtaParty;
  receiver: EtaParty;
  documentType: EtaDocumentType;
  documentVersion: '1.0' | '0.9';
  issuedAt: Date;
  activityCode: string;
  internalId: string;
  lines: EtaLineInput[];
  itemCodes: EtaItemCode[];
  /** Credit / debit notes: the ETA UUIDs of the documents they correct. */
  references?: string[];
  salesOrderReference?: string;
}

export const egpAmount = (cents: number) => Math.round(cents) / 100;

/** VAT of a line, rounded to the piaster (same rounding as the shared quote()). */
export const lineVat = (netCents: number, vatBp: number) => Math.round((netCents * vatBp) / 10_000);

/** Fallback item code when Ops has not mapped a fee line yet (EGS codes are issuer-defined: EG-<TRN>-<code>). */
export function itemCodeFor(key: string, codes: EtaItemCode[], issuerTaxId: string): EtaItemCode {
  return (
    codes.find((c) => c.key === key) ??
    codes.find((c) => c.key === 'other') ?? { key, codeType: 'EGS', code: `EG-${issuerTaxId || '000000000'}-${key.toUpperCase()}`, description: key, unitType: 'EA' }
  );
}

export function buildEtaDocument(input: EtaBuildInput): Record<string, unknown> {
  const lines = input.lines.filter((l) => l.netCents > 0);
  const invoiceLines = lines.map((l) => {
    const code = itemCodeFor(l.key, input.itemCodes, input.issuer.id);
    const vat = lineVat(l.netCents, l.vatBp);
    const net = egpAmount(l.netCents);
    return {
      description: l.description,
      itemType: code.codeType,
      itemCode: code.code,
      unitType: code.unitType,
      quantity: 1,
      internalCode: l.key,
      salesTotal: net,
      total: egpAmount(l.netCents + vat),
      valueDifference: 0,
      totalTaxableFees: 0,
      netTotal: net,
      itemsDiscount: 0,
      unitValue: { currencySold: 'EGP', amountEGP: net },
      discount: { rate: 0, amount: 0 },
      taxableItems: [{ taxType: 'T1', amount: egpAmount(vat), subType: 'V009', rate: l.vatBp / 100 }],
    };
  });
  const netCents = lines.reduce((s, l) => s + l.netCents, 0);
  const vatCents = lines.reduce((s, l) => s + lineVat(l.netCents, l.vatBp), 0);
  const doc: Record<string, unknown> = {
    issuer: { address: input.issuer.address, type: input.issuer.type, id: input.issuer.id, name: input.issuer.name },
    receiver: { address: input.receiver.address, type: input.receiver.type, id: input.receiver.id, name: input.receiver.name },
    documentType: input.documentType,
    documentTypeVersion: input.documentVersion,
    dateTimeIssued: input.issuedAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    taxpayerActivityCode: input.activityCode,
    internalID: input.internalId,
    purchaseOrderReference: '',
    purchaseOrderDescription: '',
    salesOrderReference: input.salesOrderReference ?? '',
    salesOrderDescription: '',
    proformaInvoiceNumber: '',
    ...(input.references?.length ? { references: input.references } : {}),
    invoiceLines,
    totalDiscountAmount: 0,
    totalSalesAmount: egpAmount(netCents),
    netAmount: egpAmount(netCents),
    taxTotals: [{ taxType: 'T1', amount: egpAmount(vatCents) }],
    totalAmount: egpAmount(netCents + vatCents),
    extraDiscountAmount: 0,
    totalItemsDiscountAmount: 0,
  };
  return doc;
}

export function documentTotals(lines: EtaLineInput[]) {
  const valid = lines.filter((l) => l.netCents > 0);
  const netCents = valid.reduce((s, l) => s + l.netCents, 0);
  const vatCents = valid.reduce((s, l) => s + lineVat(l.netCents, l.vatBp), 0);
  return { netCents, vatCents, totalCents: netCents + vatCents };
}

/**
 * ETA canonical serialisation (the string that is hashed and signed):
 * every property name upper-cased and quoted, followed by its value; scalar
 * values quoted as-is; arrays repeat the property name before each element.
 * Property order is the document's own order. `signatures` is excluded.
 */
export function etaCanonical(value: unknown): string {
  if (value === null || value === undefined) return '""';
  if (typeof value !== 'object') return `"${String(value)}"`;
  let out = '';
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'signatures') continue;
    const name = `"${key.toUpperCase()}"`;
    if (Array.isArray(v)) {
      out += name;
      for (const el of v) out += name + etaCanonical(el);
    } else {
      out += name + etaCanonical(v);
    }
  }
  return out;
}

export const etaHash = (doc: Record<string, unknown>) => createHash('sha256').update(etaCanonical(doc), 'utf8').digest('hex');

/** Structural checks done before anything is sent (the sandbox adapter reports these like ETA would). */
export function validateEtaDocument(doc: Record<string, unknown>): Array<{ code: string; message: string; target: string }> {
  const errors: Array<{ code: string; message: string; target: string }> = [];
  const issuer = doc.issuer as EtaParty | undefined;
  const receiver = doc.receiver as EtaParty | undefined;
  if (!issuer?.id || !/^\d{9}$/.test(issuer.id)) errors.push({ code: 'ISSUER_ID', message: 'Issuer tax registration number must be 9 digits', target: 'issuer.id' });
  if (!issuer?.name) errors.push({ code: 'ISSUER_NAME', message: 'Issuer name is missing', target: 'issuer.name' });
  if (!/^\d{4}$/.test(String(doc.taxpayerActivityCode ?? ''))) errors.push({ code: 'ACTIVITY_CODE', message: 'Taxpayer activity code must be 4 digits', target: 'taxpayerActivityCode' });
  if (!receiver?.name) errors.push({ code: 'RECEIVER_NAME', message: 'Receiver name is missing', target: 'receiver.name' });
  if (receiver?.type === 'B' && !/^\d{9}$/.test(receiver.id ?? '')) errors.push({ code: 'RECEIVER_ID', message: 'Business receiver needs a 9-digit tax registration number', target: 'receiver.id' });
  if (receiver?.type === 'P' && receiver.id && !/^\d{14}$/.test(receiver.id)) errors.push({ code: 'RECEIVER_ID', message: 'National ID must be 14 digits', target: 'receiver.id' });
  if (receiver?.type === 'B' && (!receiver.address?.governate || !receiver.address?.regionCity || !receiver.address?.street || !receiver.address?.buildingNumber)) {
    errors.push({ code: 'RECEIVER_ADDRESS', message: 'Business receiver address needs governorate, city, street and building number', target: 'receiver.address' });
  }
  if (!Array.isArray(doc.invoiceLines) || !doc.invoiceLines.length) errors.push({ code: 'NO_LINES', message: 'The document has no lines', target: 'invoiceLines' });
  if (doc.documentType !== 'I' && !(Array.isArray(doc.references) && doc.references.length)) {
    errors.push({ code: 'REFERENCES', message: 'A credit or debit note must reference the original invoice', target: 'references' });
  }
  return errors;
}
