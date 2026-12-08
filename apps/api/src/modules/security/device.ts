import { sha256 } from '../../common/crypto';

export interface DeviceInfo {
  /** Desktop | Mobile | Tablet | App */
  device: string;
  browser: string;
  os: string;
  /** Stable fingerprint of browser family + OS family + device type (versions and IP are left out on purpose). */
  hash: string;
}

const BROWSERS: Array<[RegExp, string]> = [
  [/EdgA?\/([\d]+)/, 'Edge'],
  [/OPR\/([\d]+)/, 'Opera'],
  [/SamsungBrowser\/([\d]+)/, 'Samsung Internet'],
  [/(?:Firefox|FxiOS)\/([\d]+)/, 'Firefox'],
  [/(?:Chrome|CriOS)\/([\d]+)/, 'Chrome'],
  [/Version\/([\d]+).*Safari/, 'Safari'],
];

/** Small user-agent reader: enough to tell a person which of their devices a session belongs to. */
export function parseDevice(userAgent: string | null | undefined): DeviceInfo {
  const ua = userAgent ?? '';
  let os = 'Unknown system';
  let m: RegExpExecArray | null;
  if ((m = /Android ([\d.]+)/.exec(ua))) os = `Android ${m[1].split('.')[0]}`;
  else if ((m = /(?:iPhone|iPad|iPod).*? OS (\d+)/.exec(ua))) os = `iOS ${m[1]}`;
  else if (/Windows NT/.test(ua)) os = 'Windows';
  else if (/Mac OS X/.test(ua)) os = 'macOS';
  else if (/CrOS/.test(ua)) os = 'ChromeOS';
  else if (/Linux/.test(ua)) os = 'Linux';

  let browser = 'Unknown browser';
  for (const [re, name] of BROWSERS) {
    const hit = re.exec(ua);
    if (hit) {
      browser = `${name} ${hit[1]}`;
      break;
    }
  }
  if (browser === 'Unknown browser' && ua) {
    const tool = /^([A-Za-z][\w.-]{1,30})\//.exec(ua);
    if (tool && tool[1] !== 'Mozilla') browser = tool[1];
  }

  const tablet = /iPad|Tablet|SM-T|Android(?!.*Mobile)/.test(ua);
  const mobile = /Mobi|iPhone|iPod|Android/.test(ua);
  const device = tablet ? 'Tablet' : mobile ? 'Mobile' : /Mozilla\//.test(ua) ? 'Desktop' : 'App';

  const family = (s: string) => s.replace(/\s[\d.]+$/, '');
  return { device, browser, os, hash: sha256(`${family(browser)}|${family(os)}|${device}`) };
}
