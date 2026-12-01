import {
  type Browser,
  type BrowserContext,
  type ConsoleMessage,
  type Page,
  test as base,
} from '@playwright/test';

export * from '@playwright/test';

/**
 * Every e2e test imports `test` from here, never from '@playwright/test' (lint enforces it), so
 * every test on every device fails when the browser reports that the page policy would refuse
 * something (Joel, HDR-3 C, 1 Dec 2026: the policy is report-only, with no report address, so
 * the console is where a refusal shows). Every browser window a test opens is watched: its
 * own `page` and `context`, and windows from `browser.newContext()`. So are the workers its pages
 * start, blob workers included: their refusals never reach Playwright's console events, so in
 * Chromium (CI's browser) each page's workers are read through DevTools (`watchWorkers`).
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
/** Per context: the DevTools calls still in flight, awaited before the context closes. */
const inFlight = new WeakMap<BrowserContext, Promise<unknown>[]>();

const record = (where: string, text: string) => {
  if (VIOLATION.test(text)) current?.push(`${where}: ${text}`);
};

function watch(context: BrowserContext) {
  if (watched.has(context)) return;
  watched.add(context);
  inFlight.set(context, []);
  context.on('console', (message: ConsoleMessage) =>
    record(message.page()?.url() ?? '?', message.text()),
  );
  context.on('page', (page) => track(context, watchWorkers(page)));
  for (const page of context.pages()) track(context, watchWorkers(page));
}

function track(context: BrowserContext, p: Promise<unknown>) {
  inFlight.get(context)?.push(p.catch(() => undefined));
}

/**
 * Chromium only: attaches to every worker the page starts (and any already running) and turns
 * on its log, which first replays what the worker has already logged, so a refusal made before
 * the attach is still seen. Workers' messages arrive on the page's DevTools session.
 */
async function watchWorkers(page: Page) {
  const context = page.context();
  if (context.browser()?.browserType().name() !== 'chromium') return;
  const cdp = await context.newCDPSession(page);
  let id = 0;
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (!/worker/.test(targetInfo.type)) return;
    track(
      context,
      cdp.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id: ++id, method: 'Log.enable' }),
      }),
    );
  });
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const m = JSON.parse(message) as {
      method?: string;
      params?: { entry?: { text?: string; url?: string } };
    };
    if (m.method === 'Log.entryAdded')
      record(`${page.url()} (worker)`, m.params?.entry?.text ?? '');
  });
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });
}

/** Waits for the worker watches' DevTools calls, so their replayed log is in before the end. */
async function settle(context: BrowserContext) {
  const pending = inFlight.get(context) ?? [];
  while (pending.length) await Promise.all(pending.splice(0));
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
    await settle(context);
  },
  pagePolicyWatch: [
    async ({ expectedRefusals }, use) => {
      const seen: string[] = [];
      current = seen;
      await use();
      current = undefined;
      // Each refusal once (Chromium logs a worker's twice).
      const unexpected = [...new Set(seen)].filter(
        (line) => !expectedRefusals.some((r) => r.test(line)),
      );
      base
        .expect(unexpected, 'the page policy would refuse these loads')
        .toEqual([]);
    },
    { auto: true },
  ],
});
