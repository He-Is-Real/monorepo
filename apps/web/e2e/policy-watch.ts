import {
  type Browser,
  type BrowserContext,
  type ConsoleMessage,
  test as base,
} from '@playwright/test';

export * from '@playwright/test';

/**
 * Every e2e test imports `test` from here, never from '@playwright/test' (lint enforces it), so
 * every test on every device fails when the browser reports that the page policy would refuse
 * something (Joel, HDR-3 C, 1 Dec 2026: the policy is report-only, with no report address, so
 * the console is where a refusal shows). Every browser window a test opens is watched: its
 * own `page` and `context`, and windows from `browser.newContext()`.
 */

/**
 * A refusal line. Chromium: "Loading the image '…' violates the following Content Security
 * Policy directive: … The policy is report-only, …" (older versions: "[Report Only] Refused to
 * …"). Firefox: "Content-Security-Policy: The page’s settings observed the loading of …".
 */
const VIOLATION =
  /violates the following Content Security Policy|Refused to [\s\S]*Content Security Policy|Content-Security-Policy: The page’s settings (observed|blocked)/;

let current: string[] | undefined;
const watched = new WeakSet<BrowserContext>();

function watch(context: BrowserContext) {
  if (watched.has(context)) return;
  watched.add(context);
  context.on('console', (message: ConsoleMessage) => {
    if (VIOLATION.test(message.text()))
      current?.push(`${message.page()?.url() ?? '?'}: ${message.text()}`);
  });
}

export const test = base.extend<
  { expectedRefusals: RegExp[]; pagePolicyWatch: void },
  { watchedBrowser: Browser }
>({
  // A test that provokes a refusal on purpose names it here (`test.use`); any other still fails.
  expectedRefusals: [[], { option: true }],
  watchedBrowser: [
    async ({ browser }, use) => {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options) => {
        const context = await newContext(options);
        watch(context);
        return context;
      };
      await use(browser);
    },
    { scope: 'worker', auto: true },
  ],
  context: async ({ context }, use) => {
    watch(context);
    await use(context);
  },
  pagePolicyWatch: [
    async ({ expectedRefusals }, use) => {
      const seen: string[] = [];
      current = seen;
      await use();
      current = undefined;
      const unexpected = seen.filter(
        (line) => !expectedRefusals.some((r) => r.test(line)),
      );
      base
        .expect(unexpected, 'the page policy would refuse these loads')
        .toEqual([]);
    },
    { auto: true },
  ],
});
