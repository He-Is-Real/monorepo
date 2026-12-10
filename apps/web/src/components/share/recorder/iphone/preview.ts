/*
 * IPHONE-FROZEN (BR15). This module holds behaviour a real iPhone needs, proved only by the
 * iPhone checks in docs/runbooks/manual-release-tests.md ("Browser recording on iPhone"). Change
 * it only when unavoidable, and any change means running those iPhone checks again before the
 * release.
 * The Chromium tests that imitate it are apps/web/e2e/share-recorder-apple.e2e.ts.
 */

/**
 * Shows the live camera in the page's `<video>`. On an iPhone a video without `playsinline`
 * opens the full-screen player instead of staying in the page, and one with sound may not start
 * on its own, so the preview is always muted and inline (the microphone still records; the person
 * just doesn't hear themselves). `play()` may be refused until a tap; the picture then shows on
 * the next one, so the refusal is let go.
 */
export function showLive(
  el: HTMLVideoElement | null,
  stream: MediaStream | null,
): void {
  if (!el) return;
  el.muted = true;
  el.defaultMuted = true;
  el.playsInline = true;
  el.autoplay = true;
  el.setAttribute('playsinline', '');
  el.setAttribute('muted', '');
  if (el.srcObject !== stream) el.srcObject = stream;
  if (stream) void el.play().catch(() => undefined);
}
