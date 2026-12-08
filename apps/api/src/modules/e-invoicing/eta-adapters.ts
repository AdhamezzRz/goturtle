import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { validateEtaDocument } from './eta-document';

/**
 * Pluggable ETA plumbing, selected by env vars so the app runs with no keys:
 *   ETA_SIGNER   = none (default) | http      — ETA_SIGNER_URL, ETA_SIGNER_TOKEN
 *   ETA_ADAPTER  = sandbox (default) | eta    — ETA_ENV = preprod | prod, ETA_CLIENT_ID, ETA_CLIENT_SECRET
 */

export interface EtaSigner {
  readonly name: string;
  /** CMS (CAdES-BES) signature of the canonical string, base64; null = unsigned. */
  sign(canonical: string, hashHex: string): Promise<string | null>;
}

/** No signature: valid for the sandbox and for ETA's pre-production B2C tests only. */
export class NoneSigner implements EtaSigner {
  readonly name = 'none';
  async sign() {
    return null;
  }
}

/**
 * Remote signer: the USB token / HSM lives on a signing service (for example the
 * ETA reference signer on an office PC). We POST the canonical string and its
 * SHA-256 and get the base64 CMS signature back.
 */
export class HttpSigner implements EtaSigner {
  readonly name = 'http';
  constructor(private readonly url: string, private readonly token: string | undefined) {}
  async sign(canonical: string, hashHex: string) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
      body: JSON.stringify({ canonical, sha256: hashHex }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Signer answered HTTP ${res.status}`);
    const body = (await res.json()) as { signature?: string };
    if (!body.signature) throw new Error('Signer returned no signature');
    return body.signature;
  }
}

export interface EtaSubmitResult {
  submissionId: string;
  accepted: Array<{ internalId: string; uuid: string; longId: string }>;
  rejected: Array<{ internalId: string; errors: Array<{ code?: string; message: string; target?: string | null }> }>;
}

export interface EtaDocumentState {
  /** Valid | Invalid | Rejected | Cancelled | Submitted */
  status: string;
  validationErrors?: Array<{ code?: string; message: string; target?: string | null; step?: string | null }>;
}

export interface EtaSubmitter {
  readonly name: string;
  submit(documents: Array<Record<string, unknown>>): Promise<EtaSubmitResult>;
  status(uuid: string): Promise<EtaDocumentState>;
  cancel(uuid: string, reason: string): Promise<void>;
}

/**
 * Local simulation of the ETA API: runs the same structural checks ETA does,
 * accepts valid documents straight away and marks them Valid.
 */
export class SandboxSubmitter implements EtaSubmitter {
  readonly name = 'sandbox';
  private readonly log = new Logger('EtaSandbox');
  private readonly states = new Map<string, EtaDocumentState>();
  async submit(documents: Array<Record<string, unknown>>): Promise<EtaSubmitResult> {
    const result: EtaSubmitResult = { submissionId: `SBX-${randomUUID()}`, accepted: [], rejected: [] };
    for (const doc of documents) {
      const internalId = String(doc.internalID);
      const errors = validateEtaDocument(doc);
      if (errors.length) {
        result.rejected.push({ internalId, errors });
        continue;
      }
      const uuid = createHash('sha256').update(`${internalId}:${randomUUID()}`).digest('hex').slice(0, 26).toUpperCase();
      this.states.set(uuid, { status: 'Valid' });
      result.accepted.push({ internalId, uuid, longId: `SBX${uuid}${Date.now()}` });
    }
    this.log.log(`[sandbox] submission ${result.submissionId}: ${result.accepted.length} accepted, ${result.rejected.length} rejected`);
    return result;
  }
  async status(uuid: string): Promise<EtaDocumentState> {
    return this.states.get(uuid) ?? { status: 'Valid' };
  }
  async cancel(uuid: string): Promise<void> {
    this.states.set(uuid, { status: 'Cancelled' });
  }
}

export const ETA_URLS = {
  preprod: { identity: 'https://id.preprod.eta.gov.eg/connect/token', api: 'https://api.preprod.invoicing.eta.gov.eg' },
  prod: { identity: 'https://id.eta.gov.eg/connect/token', api: 'https://api.invoicing.eta.gov.eg' },
} as const;

/** The real ETA invoicing API (OAuth client credentials of the ERP system registered on the ETA portal). */
export class EtaApiSubmitter implements EtaSubmitter {
  readonly name = 'eta';
  private token: { value: string; until: number } | null = null;
  constructor(private readonly env: keyof typeof ETA_URLS, private readonly clientId: string, private readonly clientSecret: string) {}

  private async auth(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 30_000) return this.token.value;
    const res = await fetch(ETA_URLS[this.env].identity, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.clientId, client_secret: this.clientSecret, scope: 'InvoicingAPI' }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`ETA login failed: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, until: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async call(path: string, init: RequestInit = {}) {
    const res = await fetch(`${ETA_URLS[this.env].api}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await this.auth()}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok && res.status !== 202) throw new Error(`ETA ${path} answered HTTP ${res.status}: ${text.slice(0, 300)}`);
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  async submit(documents: Array<Record<string, unknown>>): Promise<EtaSubmitResult> {
    const body = await this.call('/api/v1/documentsubmissions', { method: 'POST', body: JSON.stringify({ documents }) });
    type Accepted = { uuid: string; longId: string; internalId: string };
    type Rejected = { internalId: string; error?: { details?: Array<{ code?: string; message: string; target?: string }> ; message?: string } };
    return {
      submissionId: String(body.submissionId ?? ''),
      accepted: ((body.acceptedDocuments as Accepted[] | undefined) ?? []).map((d) => ({ internalId: d.internalId, uuid: d.uuid, longId: d.longId })),
      rejected: ((body.rejectedDocuments as Rejected[] | undefined) ?? []).map((d) => ({
        internalId: d.internalId,
        errors: d.error?.details?.length ? d.error.details : [{ message: d.error?.message ?? 'Rejected by ETA' }],
      })),
    };
  }

  async status(uuid: string): Promise<EtaDocumentState> {
    const body = await this.call(`/api/v1/documents/${encodeURIComponent(uuid)}/details`);
    const results = (body.validationResults as { validationSteps?: Array<{ name?: string; status?: string; error?: { error?: string; errorCode?: string; propertyPath?: string } }> } | undefined)?.validationSteps ?? [];
    return {
      status: String(body.status ?? 'Submitted'),
      validationErrors: results.filter((s) => s.status === 'Invalid').map((s) => ({ code: s.error?.errorCode, message: s.error?.error ?? 'Invalid', target: s.error?.propertyPath ?? null, step: s.name ?? null })),
    };
  }

  async cancel(uuid: string, reason: string): Promise<void> {
    await this.call(`/api/v1.0/documents/state/${encodeURIComponent(uuid)}/state`, { method: 'PUT', body: JSON.stringify({ status: 'cancelled', reason }) });
  }
}

export function etaSignerFromEnv(): EtaSigner {
  if ((process.env.ETA_SIGNER ?? 'none') === 'http' && process.env.ETA_SIGNER_URL) return new HttpSigner(process.env.ETA_SIGNER_URL, process.env.ETA_SIGNER_TOKEN);
  return new NoneSigner();
}

export function etaSubmitterFromEnv(): EtaSubmitter {
  const env = process.env.ETA_ENV === 'prod' ? 'prod' : 'preprod';
  if ((process.env.ETA_ADAPTER ?? 'sandbox') === 'eta' && process.env.ETA_CLIENT_ID && process.env.ETA_CLIENT_SECRET) {
    return new EtaApiSubmitter(env, process.env.ETA_CLIENT_ID, process.env.ETA_CLIENT_SECRET);
  }
  return new SandboxSubmitter();
}
