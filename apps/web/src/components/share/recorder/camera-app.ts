/**
 * Whether this browser can open the device's camera app (or voice recorder) from a file input's
 * `capture`: a phone or tablet on Android, iOS or iPadOS. A computer's browser ignores `capture`
 * and opens its file chooser, touch screen or not, so it gets no camera app button
 * (REQ-SHR-155). The touch-screen check (touch-screen.ts) is the wrong test here: a Windows touch
 * computer has a coarse pointer and still opens files.
 *
 * `userAgentData.mobile` says yes on an Android phone (Chromium browsers); an Android tablet says
 * no there, so the user agent is read as well. iPadOS reports itself as a Mac: a "Mac" with a
 * touch screen is an iPad.
 */
export function opensCameraApp(): boolean {
  if (typeof navigator === 'undefined') return false;
  const data = (navigator as { userAgentData?: { mobile?: boolean } })
    .userAgentData;
  if (data?.mobile) return true;
  const ua = navigator.userAgent;
  if (/\b(Android|iPhone|iPad|iPod)\b/.test(ua)) return true;
  return /\bMacintosh\b/.test(ua) && navigator.maxTouchPoints > 1;
}
