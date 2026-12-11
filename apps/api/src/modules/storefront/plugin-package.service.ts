import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DomainError } from '../../common/errors';
import { createZip, type ZipEntry } from './zip';

export const WOOCOMMERCE_PLUGIN_SLUG = 'goturtle-for-woocommerce';
/** The literal in the plugin's main file that is replaced with this installation's URL when the zip is built. */
export const DEFAULT_API_BASE_PLACEHOLDER = 'https://goturtle.example.com';

export interface PluginInfo {
  slug: string;
  name: string;
  version: string;
  requires: { wordpress: string | null; php: string | null; woocommerce: string | null };
  testedUpTo: { wordpress: string | null; woocommerce: string | null };
  files: number;
}

interface Source {
  dir: string;
  mainFile: string;
  /** Changes whenever any file does (count + newest mtime + total size). */
  signature: string;
  files: Array<{ rel: string; abs: string }>;
}

/** Files that never ship in the zip. */
const EXCLUDED = /(^|\/)(\.[^/]+|node_modules|vendor|tests?|composer\.(json|lock)|phpcs\.xml(\.dist)?|package(-lock)?\.json|Thumbs\.db)$/i;

/**
 * Packages the WooCommerce plugin that lives in the repository
 * (integrations/wordpress/goturtle-for-woocommerce) into an installable zip —
 * on demand, in Node, so it works on the production host where the build is
 * `npm run build` with no PHP and no zip binary. The result is cached in
 * memory until a source file changes.
 */
@Injectable()
export class PluginPackageService {
  private readonly log = new Logger('PluginPackage');
  private cache: { key: string; zip: Buffer; sha256: string } | null = null;

  /** Where the plugin source is on disk (repo checkout); PLUGINS_DIR overrides it. */
  private locate(): string | null {
    const candidates = [
      process.env.PLUGINS_DIR ? resolve(process.env.PLUGINS_DIR, WOOCOMMERCE_PLUGIN_SLUG) : '',
      resolve(__dirname, '..', '..', '..', '..', '..', 'integrations', 'wordpress', WOOCOMMERCE_PLUGIN_SLUG),
      resolve(process.cwd(), 'integrations', 'wordpress', WOOCOMMERCE_PLUGIN_SLUG),
      resolve(process.cwd(), '..', '..', 'integrations', 'wordpress', WOOCOMMERCE_PLUGIN_SLUG),
    ].filter(Boolean);
    return candidates.find((d) => existsSync(join(d, `${WOOCOMMERCE_PLUGIN_SLUG}.php`))) ?? null;
  }

  private source(): Source {
    const dir = this.locate();
    if (!dir) {
      this.log.error('WooCommerce plugin source not found (integrations/wordpress/goturtle-for-woocommerce)');
      throw new DomainError('PLUGIN_UNAVAILABLE', 'The plugin package is not available on this server', HttpStatus.SERVICE_UNAVAILABLE);
    }
    const files: Source['files'] = [];
    let newest = 0;
    let bytes = 0;
    const walk = (abs: string, rel: string) => {
      for (const name of readdirSync(abs).sort()) {
        const childRel = rel ? `${rel}/${name}` : name;
        if (EXCLUDED.test(childRel)) continue;
        const childAbs = join(abs, name);
        const st = statSync(childAbs);
        if (st.isDirectory()) walk(childAbs, childRel);
        else if (st.isFile()) {
          files.push({ rel: childRel, abs: childAbs });
          newest = Math.max(newest, st.mtimeMs);
          bytes += st.size;
        }
      }
    };
    walk(dir, '');
    return { dir, mainFile: join(dir, `${WOOCOMMERCE_PLUGIN_SLUG}.php`), signature: `${files.length}:${Math.round(newest)}:${bytes}`, files };
  }

  info(): PluginInfo {
    const src = this.source();
    const head = readFileSync(src.mainFile, 'utf8').slice(0, 4000);
    // "Tested up to" lives in readme.txt (WordPress convention); everything else is in the plugin header.
    const readmePath = join(src.dir, 'readme.txt');
    const readme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8').slice(0, 2000) : '';
    const pattern = (label: string) => new RegExp(`^[ \\t/*#@]*${label}:\\s*(.+)$`, 'mi');
    const field = (label: string) => (pattern(label).exec(head) ?? pattern(label).exec(readme))?.[1].trim() ?? null;
    const version = field('Version');
    if (!version) throw new DomainError('PLUGIN_UNAVAILABLE', 'The plugin package has no version header', HttpStatus.SERVICE_UNAVAILABLE);
    return {
      slug: WOOCOMMERCE_PLUGIN_SLUG,
      name: field('Plugin Name') ?? 'GoTurtle for WooCommerce',
      version,
      requires: { wordpress: field('Requires at least'), php: field('Requires PHP'), woocommerce: field('WC requires at least') },
      testedUpTo: { wordpress: field('Tested up to'), woocommerce: field('WC tested up to') },
      files: src.files.length,
    };
  }

  /** The installable zip. `apiBase` (this installation's public URL) becomes the plugin's default API address. */
  build(apiBase: string): { zip: Buffer; sha256: string; fileName: string; version: string } {
    const src = this.source();
    const { version } = this.info();
    const key = `${src.signature}|${apiBase}`;
    if (!this.cache || this.cache.key !== key) {
      const entries: ZipEntry[] = src.files.map((f) => {
        let data = readFileSync(f.abs);
        if (f.abs === src.mainFile) {
          data = Buffer.from(data.toString('utf8').split(`'${DEFAULT_API_BASE_PLACEHOLDER}'`).join(`'${apiBase.replace(/['\\]/g, '')}'`), 'utf8');
        }
        return { name: `${WOOCOMMERCE_PLUGIN_SLUG}/${f.rel}`, data };
      });
      const zip = createZip(entries);
      this.cache = { key, zip, sha256: sha256Buffer(zip) };
    }
    return { zip: this.cache.zip, sha256: this.cache.sha256, fileName: `${WOOCOMMERCE_PLUGIN_SLUG}-${version}.zip`, version };
  }
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}
