// Our server's time, kept by the browser without trusting the device's clock, which people set hours
// wrong: the time the page was sent, and the time passed since.

let sent: { at: number; date: number; running: number } | null = null;

/** The page just received was rendered at `at` (ms) by our server's clock. An older page says nothing. */
export function pageSentAt(at: number): void {
  if (sent && at <= sent.at) return;
  sent = { at, date: Date.now(), running: performance.now() };
}

/**
 * The time now by our server's clock; the device's own until a page has said. The device's clock
 * also counts time asleep or in a page the browser kept, which `performance.now()` may not; the
 * latter still counts if the device's clock is put back meanwhile.
 */
export function timeByServer(): number {
  if (!sent) return Date.now();
  return (
    sent.at + Math.max(Date.now() - sent.date, performance.now() - sent.running)
  );
}
