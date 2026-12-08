import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { fetchWithTimeout } from '../notifications/providers/http';

export interface GatewayResult {
  ok: boolean;
  /** Paymob id of the refund / void transaction. */
  transactionId?: string;
  error?: string;
}

/** Refund / void at the payment gateway. `console` (default) simulates; `paymob` calls the Accept API. */
export interface GatewayAdapter {
  readonly name: string;
  refund(transactionId: string, amountCents: number): Promise<GatewayResult>;
  void(transactionId: string): Promise<GatewayResult>;
}

export class ConsoleGateway implements GatewayAdapter {
  readonly name = 'console';
  private readonly log = new Logger('PaymobConsole');
  async refund(transactionId: string, amountCents: number): Promise<GatewayResult> {
    this.log.log(`[console] refund ${amountCents} piasters of transaction ${transactionId}`);
    return { ok: true, transactionId: `SBX-R-${randomUUID().slice(0, 12)}` };
  }
  async void(transactionId: string): Promise<GatewayResult> {
    this.log.log(`[console] void transaction ${transactionId}`);
    return { ok: true, transactionId: `SBX-V-${randomUUID().slice(0, 12)}` };
  }
}

export class PaymobGateway implements GatewayAdapter {
  readonly name = 'paymob';
  constructor(private readonly secretKey: string, private readonly baseUrl = (process.env.PAYMOB_BASE_URL || 'https://accept.paymob.com').replace(/\/$/, '')) {}
  private async call(path: string, body: Record<string, unknown>): Promise<GatewayResult> {
    const res = await fetchWithTimeout(`${this.baseUrl}${path}`, {
      method: 'POST',
      timeoutMs: 20_000,
      headers: { Authorization: `Token ${this.secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const parsed = (res.json && typeof res.json === 'object' ? res.json : {}) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${String(parsed.detail ?? parsed.message ?? res.text).slice(0, 200)}` };
    const success = parsed.success === true || (parsed.success === undefined && !parsed.error_occured);
    return success ? { ok: true, transactionId: String(parsed.id ?? '') } : { ok: false, transactionId: parsed.id ? String(parsed.id) : undefined, error: String(parsed.data && typeof parsed.data === 'object' ? (parsed.data as Record<string, unknown>).message ?? 'Declined' : 'Declined') };
  }
  refund(transactionId: string, amountCents: number) {
    return this.call('/api/acceptance/void_refund/refund', { transaction_id: transactionId, amount_cents: amountCents });
  }
  void(transactionId: string) {
    return this.call('/api/acceptance/void_refund/void', { transaction_id: transactionId });
  }
}

export function gatewayFromEnv(): GatewayAdapter {
  if (process.env.PAYMENT_PROVIDER === 'paymob' && process.env.PAYMOB_SECRET_KEY) return new PaymobGateway(process.env.PAYMOB_SECRET_KEY);
  return new ConsoleGateway();
}

/** Which mode a Paymob key belongs to, from its prefix (egy_sk_test_… / egy_sk_live_…). */
export function keyMode(key: string | undefined): 'test' | 'live' | null {
  if (!key) return null;
  if (/_test_/i.test(key)) return 'test';
  if (/_live_/i.test(key)) return 'live';
  return null;
}
