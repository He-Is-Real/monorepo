import { expect, type Locator, type Page } from '@playwright/test';

/**
 * How long Clerk may take to show its form. Its development service is slow now and then: usually
 * the form is there 1 to 2 s after the page, but 9.5 s was measured (2026-12-15), waiting for
 * Clerk's own answers.
 */
const CLERK_FORM_MS = 25_000;

/** What the page says about Clerk: its form is there, it can't come, or what is still awaited. */
function clerkState(page: Page) {
  return page.evaluate(() => {
    const clerk = (
      window as unknown as { Clerk?: { loaded?: boolean; status?: string } }
    ).Clerk;
    if (document.querySelector('.cl-formFieldInput__identifier'))
      return 'its form is there';
    // Next keeps the page before this one, hidden, so only a heading on the screen counts.
    const heading = [...document.querySelectorAll('main h1')].find(
      (h) => h.getClientRects().length > 0,
    )?.textContent;
    if (heading === 'Something went wrong')
      return 'FAILED: our own page is an error (or refused us: too many requests)';
    if (clerk?.status === 'error')
      return 'FAILED: Clerk says it could not load';
    if (heading !== 'Welcome') return 'NOT THERE: this is not the sign-in page';
    if (!clerk)
      return performance
        .getEntriesByType('resource')
        .some((r) => r.name.includes('/clerk.browser.js'))
        ? 'NOT LOADED: Clerk’s script was asked for and could not be fetched'
        : 'SLOW: Clerk’s script has not arrived';
    return clerk.loaded
      ? 'NOT SHOWN: Clerk has loaded, but its form is not there'
      : 'SLOW: Clerk’s script runs, but is still waiting for Clerk’s service';
  });
}

/**
 * The email box of Clerk's form on the sign-in page, once Clerk has shown it. Stops at once when it
 * can't come, and says why it didn't: failed, or still slow after `CLERK_FORM_MS`.
 */
export async function clerkEmailBox(page: Page): Promise<Locator> {
  let state = '';
  await expect
    .poll(
      async () => {
        // Between two pages there is nothing to ask: again in a moment.
        state = await clerkState(page).catch(() => 'the page was changing');
        return /^(its form is there|FAILED)/.test(state);
      },
      { timeout: CLERK_FORM_MS, message: 'Clerk’s sign-in form' },
    )
    .toBe(true)
    .catch(() => undefined); // said below, with the reason
  expect(state, `Clerk’s sign-in form, within ${CLERK_FORM_MS / 1000} s`).toBe(
    'its form is there',
  );
  const box = page.getByLabel(/email address/i);
  await expect(box).toBeVisible();
  return box;
}

// Every control in Clerk's card, measured (44 px touch targets, apps/web/AGENTS.md). The web e2e suite
// can't see these: its stand-in for Clerk is a plain box with nothing to press. One exception:
// Clerk's own logo link ("Secured by Clerk"), which Clerk's appearance settings can't reach.
// Used on the first step (clerk.behaviour.ts) and the email code step (account.behaviour.ts,
// which signs in anyway, so no extra code is sent to the test user).
export async function expectClerkTargetsFullSize(page: Page) {
  const small = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.cl-rootBox a, .cl-rootBox button, .cl-rootBox input',
      ),
    ]
      .filter(
        (e) =>
          e.getClientRects().length > 0 &&
          e.getAttribute('tabindex') !== '-1' &&
          !e.closest('[aria-hidden="true"]') &&
          !e.matches('a[href^="https://go.clerk.com/"]'),
      )
      .map((e) => {
        const r = e.getBoundingClientRect();
        const name =
          e.getAttribute('aria-label') ||
          e.textContent?.trim() ||
          e.getAttribute('name') ||
          '';
        return { name, width: r.width, height: r.height };
      })
      .filter((t) => t.width < 44 || t.height < 44),
  );
  expect(small, 'Clerk controls smaller than 44 × 44 px').toEqual([]);
}

export async function expectFitsScreen(page: Page, width: number) {
  const box = await page.locator('.cl-cardBox').boundingBox();
  expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
    'no horizontal scroll',
  ).toBe(true);
}

/**
 * Clerk's code step, once the code can be checked. Clerk shows the code boxes at once and asks
 * its server to send the code (`prepare_first_factor`) meanwhile; a code typed before that
 * answers is refused ("You need to send a verification code before attempting to verify") and
 * the sign-in stops there (CI, 2026-11-20). Start this before pressing Continue.
 */
export function codeSent(page: Page) {
  return page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname.endsWith('/prepare_first_factor') &&
      r.request().method() === 'POST',
  );
}

/**
 * WCAG 1.4.11 (non-text contrast, WC1): the edges of the email box and the Google button are at
 * least 3:1 against the card. Clerk draws its own edge as a 1 px shadow of `colorBorder` at a
 * tenth of its strength (about 1.1:1 in dark, 1.3:1 in light), so the site gives them a border.
 * The edge is the best of the border and any 1 px ring shadow, composited over what's behind,
 * as the browser paints it.
 */
export async function expectClerkEdges(page: Page) {
  expect(
    await clerkEdgeProblems(page),
    'Clerk edges under 3:1 (WCAG 1.4.11)',
  ).toEqual([]);
}

/** Each edge under 3:1, as the page is now; none when all is well. */
export function clerkEdgeProblems(
  page: Page,
  /** What to measure: a name for the report, and where it is. Every match is measured. */
  boxes: [name: string, selector: string][] = [
    ['the email box', '.cl-formFieldInput__identifier'],
    ['the Google button', '.cl-socialButtonsBlockButton__google'],
  ],
) {
  return page.evaluate((boxes) => {
    const ctx = document
      .createElement('canvas')
      .getContext('2d', { willReadFrequently: true });
    if (!ctx) return ['no canvas'];
    const paint = (colours: string[]) => {
      ctx.globalCompositeOperation = 'copy';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
      ctx.globalCompositeOperation = 'source-over';
      for (const c of colours) {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
      }
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
      return (x + 0.05) / (y + 0.05);
    };
    // Each shadow layer's colour where it is a ring (no offset or blur, 1 px or more of spread).
    const rings = (shadow: string) =>
      shadow
        .split(/,(?![^(]*\))/)
        .map((layer) => layer.trim())
        .filter((layer) => / 0px 0px 0px [1-9][\d.]*px$/.test(layer))
        .map((layer) => layer.replace(/ 0px 0px 0px [\d.]+px$/, ''));
    const problems: string[] = [];
    const drawn = boxes.flatMap(([name, selector]) => {
      const els = [...document.querySelectorAll<HTMLElement>(selector)];
      if (els.length === 0) problems.push(`${name}: not found`);
      return els.map((el) => ({ name, el }));
    });
    for (const { name, el } of drawn) {
      const behind: string[] = [];
      for (let a = el.parentElement; a; a = a.parentElement)
        behind.unshift(getComputedStyle(a).backgroundColor);
      const style = getComputedStyle(el);
      const back = paint(behind);
      const edges = [
        ...(parseFloat(style.borderTopWidth) >= 1
          ? [style.borderTopColor]
          : []),
        ...rings(style.boxShadow),
      ].map((c) => paint([...behind, c]));
      const best = Math.max(1, ...edges.map((e) => ratio(e, back)));
      if (best < 3) problems.push(`${name}: its edge is ${best.toFixed(2)}:1`);
    }
    return problems;
  }, boxes);
}
