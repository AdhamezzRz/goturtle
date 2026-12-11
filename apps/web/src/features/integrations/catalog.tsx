import { cn } from '@/lib/cn';
import type { BadgeTone } from '@/components/ui';
import type { EventOutcome, StoreProvider } from './types';

export type CredKey = 'accessToken' | 'authorizationToken' | 'webhookSecret' | 'consumerKey' | 'consumerSecret' | 'clientId' | 'clientSecret';

export interface CredField {
  key: CredKey;
  /** Needed before GoTurtle can call the store (import, status updates, automatic webhooks). */
  required?: boolean;
  placeholder?: string;
}

export interface Platform {
  provider: StoreProvider;
  label: string;
  /** The platform's brand colour. */
  color: string;
  letter: string;
  placeholder: string;
  domain: RegExp;
  /** Credential forms; Shopify has two ways in (Dev Dashboard app, or an older admin-created app). */
  modes: Array<{ id: string; fields: CredField[] }>;
  /** Number of "where do I find these" steps per mode (`integ.access.<P>.<mode>.<n>`). */
  accessSteps: Record<string, number>;
  /** Number of copy-paste webhook steps (`integ.manual.<P>.<n>`). */
  manualSteps: number;
  /** The platform cannot send a custom header, so the secret may ride in the URL. */
  tokenInUrl: boolean;
  /** Which of our secrets the merchant pastes into the store, if any. */
  usesOurSecret: boolean;
  /** Connecting needs an app in the platform's partner portal (a developer task). */
  needsApp: boolean;
  /** The store names its payment methods freely, so the cash-on-delivery names are configurable. */
  hasCodGateways: boolean;
}

const HOST = /^[a-z0-9][a-z0-9.-]{1,120}(\/[a-z0-9._-]{1,60})?$/i;

export const PLATFORMS: Record<StoreProvider, Platform> = {
  SHOPIFY: {
    provider: 'SHOPIFY', label: 'Shopify', color: '#95BF47', letter: 'S', placeholder: 'your-store.myshopify.com', domain: /^[a-z0-9-]+\.myshopify\.com$/i,
    modes: [
      { id: 'app', fields: [{ key: 'clientId', required: true }, { key: 'clientSecret', required: true }] },
      { id: 'token', fields: [{ key: 'accessToken', required: true, placeholder: 'shpat_…' }, { key: 'clientSecret' }, { key: 'webhookSecret' }] },
    ],
    accessSteps: { app: 4, token: 2 }, manualSteps: 4, tokenInUrl: false, usesOurSecret: false, needsApp: false, hasCodGateways: true,
  },
  WOOCOMMERCE: {
    provider: 'WOOCOMMERCE', label: 'WooCommerce', color: '#7F54B3', letter: 'W', placeholder: 'shop.example.com', domain: HOST,
    modes: [{ id: 'keys', fields: [{ key: 'consumerKey', required: true, placeholder: 'ck_…' }, { key: 'consumerSecret', required: true, placeholder: 'cs_…' }] }],
    accessSteps: { keys: 3 }, manualSteps: 4, tokenInUrl: false, usesOurSecret: true, needsApp: false, hasCodGateways: true,
  },
  EASYORDERS: {
    provider: 'EASYORDERS', label: 'EasyOrders', color: '#ff6b00', letter: 'E', placeholder: 'mystore.easy-orders.net', domain: HOST,
    modes: [{ id: 'keys', fields: [{ key: 'accessToken', required: true }, { key: 'webhookSecret' }] }],
    accessSteps: { keys: 2 }, manualSteps: 4, tokenInUrl: true, usesOurSecret: false, needsApp: false, hasCodGateways: false,
  },
  SALLA: {
    provider: 'SALLA', label: 'Salla', color: '#004d5a', letter: 'س', placeholder: 'mystore.salla.sa', domain: HOST,
    modes: [{ id: 'keys', fields: [{ key: 'accessToken', required: true }, { key: 'webhookSecret' }] }],
    accessSteps: { keys: 3 }, manualSteps: 3, tokenInUrl: false, usesOurSecret: true, needsApp: true, hasCodGateways: false,
  },
  ZID: {
    provider: 'ZID', label: 'Zid', color: '#5a2d82', letter: 'ز', placeholder: 'mystore.zid.store', domain: HOST,
    modes: [{ id: 'keys', fields: [{ key: 'accessToken', required: true }, { key: 'authorizationToken', required: true }, { key: 'webhookSecret' }] }],
    accessSteps: { keys: 2 }, manualSteps: 3, tokenInUrl: true, usesOurSecret: true, needsApp: true, hasCodGateways: false,
  },
  YOUCAN: {
    provider: 'YOUCAN', label: 'YouCan', color: '#6b4eff', letter: 'Y', placeholder: 'mystore.youcan.shop', domain: HOST,
    modes: [{ id: 'keys', fields: [{ key: 'accessToken', required: true }, { key: 'webhookSecret' }] }],
    accessSteps: { keys: 2 }, manualSteps: 3, tokenInUrl: false, usesOurSecret: false, needsApp: true, hasCodGateways: false,
  },
};

export const PLATFORM_ORDER: StoreProvider[] = ['SHOPIFY', 'WOOCOMMERCE', 'EASYORDERS', 'SALLA', 'ZID', 'YOUCAN'];

export const isStoreProvider = (p: string): p is StoreProvider => p in PLATFORMS;

export const platformLabel = (p: string) => (isStoreProvider(p) ? PLATFORMS[p].label : p.charAt(0) + p.slice(1).toLowerCase());

export function cleanDomain(v: string) {
  return v.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

const SIZES = { sm: 'h-9 w-9 rounded-lg text-base', md: 'h-11 w-11 rounded-xl text-lg', lg: 'h-14 w-14 rounded-2xl text-2xl' };

/** Brand-coloured tile with the platform's initial (we do not ship the platforms' logo artwork). */
export function PlatformLogo({ provider, size = 'md', className }: { provider: string; size?: keyof typeof SIZES; className?: string }) {
  const p = isStoreProvider(provider) ? PLATFORMS[provider] : null;
  return (
    <span aria-hidden className={cn('grid shrink-0 place-items-center font-display font-extrabold text-white', SIZES[size], className)} style={{ backgroundColor: p?.color ?? '#64748b' }}>
      {p?.letter ?? provider.charAt(0)}
    </span>
  );
}

export const OUTCOME_TONE: Record<EventOutcome, BadgeTone> = {
  PENDING: 'progress',
  CREATED: 'success',
  SYNCED: 'success',
  DUPLICATE: 'neutral',
  SKIPPED: 'neutral',
  CANCELLED: 'warning',
  REJECTED: 'danger',
  FAILED: 'danger',
};

export const OUTCOMES: EventOutcome[] = ['CREATED', 'SYNCED', 'DUPLICATE', 'SKIPPED', 'CANCELLED', 'PENDING', 'REJECTED', 'FAILED'];

const EXACT_REASONS: Record<string, string> = {
  'Connection is paused': 'paused',
  'Automatic order creation is off': 'autoOff',
  'This order was already imported': 'duplicate',
  'Only cash-on-delivery orders are imported (import rules)': 'ruleCod',
  'Only orders paid online are imported (import rules)': 'rulePrepaid',
  'The online payment has not gone through yet (import rules)': 'ruleUnpaid',
  'No shipment exists for this store order': 'noShipment',
  'The shipment could not be cancelled at this stage (already picked up or finished)': 'tooLateToCancel',
};

/**
 * The API writes log reasons in English. The common ones are shown in the
 * reader's language; anything else is shown as written.
 */
export function reasonText(t: (key: string) => string, reason: string | null | undefined): string {
  if (!reason) return '';
  const lead = reason.match(/^(#?[^\s:]{1,40}): (?=[A-Z][A-Z_]+: )/);
  const rest = lead ? reason.slice(lead[0].length) : reason;
  const code = rest.match(/^([A-Z][A-Z_]+): /);
  const key = code ? `integ.reason.${code[1]}` : EXACT_REASONS[rest] ? `integ.reason.${EXACT_REASONS[rest]}` : rest.startsWith('The webhook signature did not match') ? 'integ.reason.signature' : null;
  if (!key) return reason;
  const tr = t(key);
  if (tr === key) return reason;
  return lead ? `${lead[1]}: ${tr}` : tr;
}
