import { TOUCH_SCREEN } from '@heisreal/web-ui';

/**
 * A touch-first screen (a phone or tablet) rather than a mouse or trackpad: the lists on a
 * computer, Flip on a phone or tablet (BR10, BR18). Not whether the camera app opens: that is
 * camera-app.ts.
 */
export const touchScreen = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(TOUCH_SCREEN).matches;
