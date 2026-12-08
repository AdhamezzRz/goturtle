import { randomInt } from 'node:crypto';
import { PostingsService } from '../src/core/ledger/postings.service';
import { SettingsService } from '../src/modules/settings/settings.service';
import type { Money2Settings } from '../src/modules/settings/settings.registry';
import { SETTINGS } from '../src/modules/settings/settings.registry';
import type { TestContext } from './helpers';
import { API, balance, moneyHero } from './money-factories';

export { API };
export type MoneyHero = Awaited<ReturnType<typeof moneyHero>>;

/** Overrides money2 settings for a test file; `resetMoney2` puts the defaults back. */
export const setMoney2 = (t: TestContext, patch: Partial<Money2Settings>) => t.app.get(SettingsService).set('money2', patch, null);
export const resetMoney2 = (t: TestContext) => t.app.get(SettingsService).set('money2', SETTINGS.money2.defaults, null);

/** Credits the hero's earnings balance with a real COURIER_EARNING posting. */
export async function earn(t: TestContext, courierId: string, amountCents: number) {
  await t.db.transaction((tx) => t.app.get(PostingsService).courierEarning(tx, courierId, amountCents, `test:earning:${courierId}:${randomInt(1e9)}`, 'Test earning'));
}

export const payable = (t: TestContext, courierId: string) => balance(t, { courierPayable: courierId });
export const clearing = (t: TestContext) => balance(t, { company: 'CASHOUT_CLEARING' });
export const bank = (t: TestContext) => balance(t, { company: 'BANK' });
export const treasury = (t: TestContext) => balance(t, { company: 'TREASURY' });
export const advanceReceivable = (t: TestContext, courierId: string) => balance(t, { courierAdvance: courierId });

const digits = (n: number) => String(randomInt(10 ** n)).padStart(n, '0');

/** A unique Vodafone Cash wallet that never ends in 0000 (the console sandbox refuses those). */
export const walletNumber = () => `010${digits(4)}${String(1 + randomInt(9998)).padStart(4, '0')}`;

/** Saves a payout method through the API and returns it. */
export async function addWallet(hero: MoneyHero, walletPhone = walletNumber()) {
  const res = await hero.agent.post(`${API}/hero/cashouts/methods`).send({ type: 'VODAFONE_CASH', walletPhone });
  if (res.status !== 201) throw new Error(`addWallet failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { id: string; destination: string; isDefault: boolean };
}
