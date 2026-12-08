// Renders the source images @capacitor/assets needs (icons + splash) from the brand identity SVGs
// in apps/web/public/identity, so no binary artwork has to live in this folder.
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const identity = resolve(root, '..', 'web', 'public', 'identity');
const out = join(root, 'assets');
const GREEN = '#00804C';
const LIME = '#DBE64C';
const NIGHT = '#0F1A14';

const mark = await readFile(join(identity, 'mark.svg'), 'utf8');
// The arch glyph of the mark (lime on green), reused alone for the adaptive-icon foreground.
const glyph = mark.match(/<path[^>]*\/>|<path[\s\S]*?<\/path>/)?.[0];
if (!glyph) throw new Error('mark.svg: arch path not found');
const svg = (size, body, bg) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">${bg ? `<rect width="512" height="512" fill="${bg}"/>` : ''}${body}</svg>`);
// Adaptive icons crop to the centre 66%: shrink the glyph around the centre.
const centered = (scale) => `<g transform="translate(256 256) scale(${scale}) translate(-256 -256)">${glyph}</g>`;

await mkdir(out, { recursive: true });
await sharp(svg(1024, centered(1), GREEN)).png().toFile(join(out, 'icon-only.png'));
await sharp(svg(1024, centered(0.78))).png().toFile(join(out, 'icon-foreground.png'));
await sharp(svg(1024, '', GREEN)).png().toFile(join(out, 'icon-background.png'));

const wordmark = async (file, width) => sharp(await readFile(join(identity, file)), { density: 400 }).resize({ width }).png().toBuffer();
const splash = async (bg, file, name) => {
  const logo = await wordmark(file, 1100);
  await sharp({ create: { width: 2732, height: 2732, channels: 4, background: bg } }).composite([{ input: logo, gravity: 'center' }]).png().toFile(join(out, name));
};
await splash(GREEN, 'wordmark-lime.svg', 'splash.png');
await splash(NIGHT, 'wordmark-lime.svg', 'splash-dark.png');
console.log(`assets written to ${out} (accent ${LIME})`);
