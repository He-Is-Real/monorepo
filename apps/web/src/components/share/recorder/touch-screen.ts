import { TOUCH_SCREEN } from '@heisreal/web-ui';

/**
 * A phone or tablet (a touch-first screen) rather than a computer: the lists on a computer, Flip
 * on a phone or tablet (BR10, BR18), and the camera app only on a phone or tablet (REQ-SHR-155).
 */
export const touchScreen = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(TOUCH_SCREEN).matches;
