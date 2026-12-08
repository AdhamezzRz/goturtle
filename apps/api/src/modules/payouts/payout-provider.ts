import { Logger } from '@nestjs/common';
import type { HeroPayoutMethodType } from '@goturtle/shared';
import type { HeroPayoutMethodDetails } from '../../db/schema';

export interface PayoutTransferRequest {
  /** Our cash-out code, e.g. CO-000042 — sent as the transfer reference. */
  reference: string;
  amountCents: number;
  methodType: HeroPayoutMethodType;
  details: HeroPayoutMethodDetails;
  heroCode: string;
  heroName: string;
}

export interface PayoutTransferResult {
  /** PAID = money sent; PENDING = a person still has to send it; FAILED = refused, the balance returns. */
  status: 'PAID' | 'PENDING' | 'FAILED';
  providerReference?: string;
  error?: string;
}

/**
 * Sends an approved hero cash-out. Add a real wallet / bank disbursement API by
 * implementing this interface and registering it in PAYOUT_PROVIDERS.
 */
export interface PayoutProvider {
  readonly name: string;
  send(req: PayoutTransferRequest): Promise<PayoutTransferResult>;
}

/** Default: nothing is sent automatically — Finance pays from the bank / wallet portal and marks it paid. */
export class ManualPayoutProvider implements PayoutProvider {
  readonly name = 'manual';
  async send(): Promise<PayoutTransferResult> {
    return { status: 'PENDING' };
  }
}

/**
 * Sandbox: logs the transfer and reports it paid at once. A wallet number ending
 * in 0000 (or an account name containing "FAIL") is refused, to exercise the failure path.
 */
export class ConsolePayoutProvider implements PayoutProvider {
  readonly name = 'console';
  private readonly log = new Logger('PayoutProvider');

  async send(req: PayoutTransferRequest): Promise<PayoutTransferResult> {
    const target = req.details.walletPhone ?? req.details.instapayAddress ?? req.details.iban ?? req.details.accountNumber ?? '';
    if (/0000$/.test(target) || /FAIL/i.test(req.details.accountName ?? '')) {
      this.log.warn(`[console payout] ${req.reference} refused for ${target}`);
      return { status: 'FAILED', error: 'Sandbox: this destination always fails' };
    }
    this.log.log(`[console payout] ${req.reference}: ${(req.amountCents / 100).toFixed(2)} EGP → ${req.methodType} ${target} (${req.heroCode} ${req.heroName})`);
    return { status: 'PAID', providerReference: `console-${req.reference}` };
  }
}

export const PAYOUT_PROVIDERS: Record<string, PayoutProvider> = {
  manual: new ManualPayoutProvider(),
  console: new ConsolePayoutProvider(),
};

export const payoutProvider = (name: string): PayoutProvider => PAYOUT_PROVIDERS[name] ?? PAYOUT_PROVIDERS.manual;
