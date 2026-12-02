import {
  type Browser,
  type BrowserContext,
  type ConsoleMessage,
  type Page,
  test as base,
} from '@playwright/test';
import {
  type ConsoleRefusal,
  consoleLine,
  merge,
  type PageRefusal,
  parse,
  REFUSAL,
  type Violation,
} from './violations';

/**
 * Every browser test imports `test` from here (lint enforces it in apps/web/e2e and
 * apps/dev-seed/behavioural), so it fails when the browser reports that the page policy refused,
 * or would refuse, a load. The policy is report-only with no report address (Joel, HDR-3 C and
 * HDR-4 A): the tests are where a refusal is caught.
 *
 * Three ways in, so nothing is missed:
 * - Each page and frame, our own and others' (Clerk's, Stripe's, Bunny's), runs a listener for
 *   `securitypolicyviolation` before its own scripts; it says which directive refused which address.
 * - The console, for what no page sees (Chromium logs a refused frame-ancestors in the parent).
 * - Workers, blob workers included, whose refusals never reach Playwright's console events: in
 *   Chromium (the browser CI uses) each page's workers are read through DevTools (`watchWorkers`).
 * Every browser window a test opens is watched: its own `page` and `context`, and windows from
 * `browser.newContext()` or `browser.newPage()`.
 */

/** The page-side name the listener calls; Playwright exposes it in every frame. */
const BINDING = '__heisrealPolicyRefusal';

const LISTENER = `addEventListener('securitypolicyviolation', (e) => {
  const send = globalThis.${BINDING};
  if (typeof send !== 'function') return;
  send({
    document: e.documentURI,
    directive: e.effectiveDirective || e.violatedDirective,
    blocked: e.blockedURI || '(none)',
    policy: e.originalPolicy,
    disposition: e.disposition,
    source: e.sourceFile ? e.sourceFile + ':' + e.lineNumber : '',
  }).catch(() => undefined);
}, true);`;

interface Seen {
  events: PageRefusal[];
  console: ConsoleRefusal[];
}

let current: Seen | undefined;
const watched = new WeakSet<BrowserContext>();
/** Per context: the DevTools calls still in flight, awaited before the context closes. */
const inFlight = new WeakMap<BrowserContext, Promise<unknown>[]>();

/** Each browser tab's name, so a console line is matched only to its own tab's events. */
const tabs = new WeakMap<Page, string>();
let tabCount = 0;
const tabOf = (page: Page | null | undefined): string => {
  if (!page) return '?';
  if (!tabs.has(page)) tabs.set(page, `tab ${++tabCount}`);
  return tabs.get(page) as string;
};

const record = (page: Page | null, worker: boolean, text: string) => {
  if (!REFUSAL.test(text)) return;
  const where = `${page?.url() ?? '?'}${worker ? ' (worker)' : ''}`;
  current?.console.push({
    ...parse(text),
    tab: tabOf(page),
    worker,
    line: consoleLine(where, text),
  });
};

async function watch(context: BrowserContext) {
  if (watched.has(context)) return;
  watched.add(context);
  inFlight.set(context, []);
  context.on('console', (message: ConsoleMessage) =>
    record(message.page(), false, message.text()),
  );
  context.on('page', (page) => track(context, watchWorkers(page)));
  for (const page of context.pages()) track(context, watchWorkers(page));
  await context.exposeBinding(BINDING, (source, v: Violation) => {
    current?.events.push({ ...v, tab: tabOf(source.page) });
  });
  await context.addInitScript({ content: LISTENER });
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
      params?: { entry?: { text?: string } };
    };
    if (m.method === 'Log.entryAdded')
      record(page, true, m.params?.entry?.text ?? '');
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
        await watch(context);
        return context;
      };
      await use(browser);
    },
    { scope: 'worker', auto: true },
  ],
  context: async ({ context }, use) => {
    await watch(context);
    await use(context);
    await settle(context);
  },
  pagePolicyWatch: [
    async ({ expectedRefusals }, use) => {
      const seen: Seen = { events: [], console: [] };
      current = seen;
      await use();
      current = undefined;
      const unexpected = merge(seen.events, seen.console).filter(
        (line) => !expectedRefusals.some((r) => r.test(line)),
      );
      base
        .expect(
          unexpected,
          'the page policy refused, or would refuse, these loads (directive, address, page)',
        )
        .toEqual([]);
    },
    { auto: true },
  ],
});
