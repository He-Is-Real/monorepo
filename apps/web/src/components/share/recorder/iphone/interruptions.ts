/*
 * IPHONE-FROZEN (BR15). This module holds behaviour a real iPhone needs, proved only by the
 * iPhone checks in docs/runbooks/manual-release-tests.md ("Browser recording on iPhone"). Change
 * it only when unavoidable, and any change means running those iPhone checks again before the
 * release.
 * The Chromium tests that imitate it are apps/web/e2e/share-recorder-apple.e2e.ts.
 */

/**
 * What takes the camera away from the page. An iPhone stops or silences the camera and
 * microphone when the person switches app, locks the screen or takes a call: the page is hidden
 * (`visibilitychange`, `pagehide`) and the tracks are muted, or ended for good. Android and
 * computers do some of the same. So:
 *
 * - `away`: the page was hidden or a track went silent. The recorder pauses; the person resumes
 *   when they're back, carrying on the same recording.
 * - `ended`: a track ended without the page stopping it (the camera was taken for good). The
 *   recording can't carry on: what was recorded so far goes to the review.
 *
 * Answers a function that stops watching.
 */
export function watchInterruptions(
  stream: MediaStream,
  on: { away: () => void; ended: () => void },
): () => void {
  const hidden = () => {
    if (document.visibilityState === 'hidden') on.away();
  };
  const away = () => on.away();
  const ended = () => on.ended();
  document.addEventListener('visibilitychange', hidden);
  window.addEventListener('pagehide', away);
  const tracks = stream.getTracks();
  for (const t of tracks) {
    t.addEventListener('mute', away);
    t.addEventListener('ended', ended);
  }
  return () => {
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('pagehide', away);
    for (const t of tracks) {
      t.removeEventListener('mute', away);
      t.removeEventListener('ended', ended);
    }
  };
}

/**
 * No track has ended: a paused recording can carry on. A track still muted just after the person
 * comes back counts as live (an iPhone gives the camera back a moment later).
 */
export function stillLive(stream: MediaStream | null): boolean {
  if (!stream) return false;
  const tracks = stream.getTracks();
  return tracks.length > 0 && tracks.every((t) => t.readyState === 'live');
}
