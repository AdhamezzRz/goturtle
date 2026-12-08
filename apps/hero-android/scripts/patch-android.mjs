// Applies GoTurtle's native settings to the generated Android project (android/ is not committed):
// permissions for GPS, camera, barcode and notifications, the ML Kit scanner module, the app
// version, and the hero URL used by the offline page. Idempotent.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const heroUrl = process.env.HERO_APP_URL || 'https://goturtle.example.com/hero';

writeFileSync(join(root, 'www', 'config.js'), `window.HERO_APP_URL = ${JSON.stringify(heroUrl)};\n`);

const manifestPath = join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (!existsSync(manifestPath)) throw new Error('android/ is missing: run `npx cap add android` first');
let manifest = readFileSync(manifestPath, 'utf8');
const permissions = [
  'android.permission.ACCESS_COARSE_LOCATION',
  'android.permission.ACCESS_FINE_LOCATION',
  'android.permission.CAMERA',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.VIBRATE',
];
const features = ['android.hardware.location.gps', 'android.hardware.camera'];
const lines = [
  ...permissions.filter((p) => !manifest.includes(`"${p}"`)).map((p) => `    <uses-permission android:name="${p}" />`),
  ...features.filter((f) => !manifest.includes(`"${f}"`)).map((f) => `    <uses-feature android:name="${f}" android:required="false" />`),
];
if (lines.length) manifest = manifest.replace(/\n<\/manifest>/, `\n${lines.join('\n')}\n</manifest>`);
if (!manifest.includes('com.google.mlkit.vision.DEPENDENCIES')) {
  // Pre-installs the Google code scanner module with the app instead of on first scan.
  manifest = manifest.replace(/(<application[^>]*>)/, `$1\n        <meta-data android:name="com.google.mlkit.vision.DEPENDENCIES" android:value="barcode_ui" />`);
}
writeFileSync(manifestPath, manifest);

// versionName from package.json; versionCode from CI (GITHUB_RUN_NUMBER) or 1.
const gradlePath = join(root, 'android', 'app', 'build.gradle');
const versionCode = Number(process.env.HERO_VERSION_CODE || process.env.GITHUB_RUN_NUMBER || 1);
let gradle = readFileSync(gradlePath, 'utf8');
gradle = gradle.replace(/versionCode \d+/, `versionCode ${versionCode}`).replace(/versionName "[^"]*"/, `versionName "${pkg.version}"`);
writeFileSync(gradlePath, gradle);

console.log(`android patched: ${permissions.length} permissions, ML Kit module, version ${pkg.version} (${versionCode}), url ${heroUrl}`);
