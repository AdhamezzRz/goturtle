import { installNativeGeolocation } from './geolocation';

/** v1.2 native hero app: adapters that use Capacitor plugins inside the app and web APIs elsewhere. */
export { isNative, platform } from './capacitor';
export { useKeepAwake } from './keepAwake';
export { capturePhoto, takeNativePhoto } from './camera';
export { nativeBarcodeAvailable, scanNative } from './barcode';
export { enableNativePush, nativePushAvailable, routeNativeNotificationTaps } from './push';

// Route the standard Geolocation API through the native plugin before any tracker starts.
installNativeGeolocation();
