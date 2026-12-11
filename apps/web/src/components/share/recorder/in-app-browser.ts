/**
 * The browser inside Instagram, Facebook or WhatsApp (BR9), where the camera often fails. These
 * apps say so only in their user agent (no feature tells them apart), so this one check reads it.
 * Asked only when the person chooses to record: choosing a file works there as anywhere.
 */
const IN_APP = /\b(Instagram|FBAN|FBAV|FB_IAB|FBIOS|WhatsApp)\b/i;

export function inAppBrowser(): boolean {
  return typeof navigator !== 'undefined' && IN_APP.test(navigator.userAgent);
}
