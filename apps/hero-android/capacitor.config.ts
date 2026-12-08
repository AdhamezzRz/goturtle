import type { CapacitorConfig } from '@capacitor/cli';

/**
 * GoTurtle Hero — native Android shell.
 *
 * The app loads the live hero portal (HERO_APP_URL, e.g. https://app.example.com/hero) so heroes
 * always run the current release without a store update; Capacitor injects its bridge into that
 * page and the web adapters in apps/web/src/features/expansion/native pick the native plugins.
 * When the server cannot be reached the bundled www/offline.html is shown (server.errorPath).
 */
const heroUrl = process.env.HERO_APP_URL || 'https://goturtle.example.com/hero';
const { hostname, protocol } = new URL(heroUrl);

const config: CapacitorConfig = {
  appId: 'co.goturtle.hero',
  appName: 'GoTurtle Hero',
  webDir: 'www',
  server: {
    url: heroUrl,
    cleartext: protocol === 'http:', // only for a LAN test server
    androidScheme: 'https',
    allowNavigation: [hostname],
    errorPath: 'offline.html',
  },
  android: {
    appendUserAgent: 'GoTurtleHero/1.2',
    backgroundColor: '#00804C',
    allowMixedContent: false,
    webContentsDebuggingEnabled: process.env.HERO_WEBVIEW_DEBUG === '1',
  },
  plugins: {
    SplashScreen: { launchShowDuration: 1200, launchAutoHide: true, backgroundColor: '#00804C', androidScaleType: 'CENTER_CROP', showSpinner: false },
    StatusBar: { backgroundColor: '#00804C', style: 'DARK', overlaysWebView: false },
    PushNotifications: { presentationOptions: ['badge', 'sound', 'alert'] },
  },
};

export default config;
