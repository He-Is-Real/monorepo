/**
 * The evening media resend's hour, London time. A London-clock rule, worked out only here
 * (direction: a rule about the London clock is worked out in one place). housekeeping.tf's
 * `media_resend_schedule` ("0 18 * * *" in Europe/London) starts the run at this hour: change
 * both together. The housekeeping's resend and the media worker's memory of spent jobs both read
 * {@link londonEvening}.
 */
export const RESEND_HOUR_LONDON = 18;

const londonParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
});

/** London's wall-clock time at `ms`, read as if it were UTC (so the difference is the offset). */
function londonWallClock(ms: number): number {
  const p = Object.fromEntries(
    londonParts.formatToParts(ms).map((x) => [x.type, Number(x.value)]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

/**
 * The instant of {@link RESEND_HOUR_LONDON}:00 London time on the London calendar day `days`
 * after the one `at` falls on (negative counts back). Counted in calendar days, not hours: across
 * a clock change two evenings are 23 or 25 hours apart. 18:00 never falls in a clock change
 * (those are at 01:00 UTC), so the offset read at that day's 18:00 is exact.
 */
export function londonEvening(at: number, days = 0): number {
  const wall = new Date(londonWallClock(at));
  const wallEvening = Date.UTC(
    wall.getUTCFullYear(),
    wall.getUTCMonth(),
    wall.getUTCDate() + days,
    RESEND_HOUR_LONDON,
  );
  return wallEvening - (londonWallClock(wallEvening) - wallEvening);
}
