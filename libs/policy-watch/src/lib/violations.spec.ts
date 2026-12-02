import {
  type ConsoleRefusal,
  consoleLine,
  eventLine,
  merge,
  type PageRefusal,
  parse,
  quoted,
} from './violations';

const POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://js.stripe.com; img-src 'self' blob:; worker-src 'self' blob:";

const violation = (over: Partial<PageRefusal>): PageRefusal => ({
  tab: 'tab 1',
  document: 'https://web.example/donate',
  directive: 'img-src',
  blocked: 'https://evil.example/pixel.gif',
  policy: POLICY,
  disposition: 'report',
  source: '',
  ...over,
});

describe('page policy refusal lines (REQ-DIR-034)', () => {
  it('say which directive refused which address on which page', () => {
    expect(eventLine(violation({}))).toBe(
      `https://web.example/donate: img-src refused https://evil.example/pixel.gif, directive: "img-src 'self' blob:" (report-only)`,
    );
    expect(
      eventLine(
        violation({
          disposition: 'enforce',
          source: 'https://web.example/a.js:3',
        }),
      ),
    ).toContain('(from https://web.example/a.js:3), directive: "img-src');
  });

  it('quote the directive the browser fell back to', () => {
    expect(quoted({ directive: 'script-src-elem', policy: POLICY })).toBe(
      "script-src 'self' 'unsafe-inline' https://js.stripe.com",
    );
    expect(quoted({ directive: 'connect-src', policy: POLICY })).toBe(
      "default-src 'self'",
    );
    expect(quoted({ directive: 'frame-ancestors', policy: '' })).toBe(
      'frame-ancestors',
    );
  });

  it('pick the directive and address out of a Chromium console line', () => {
    const text = `Loading the script 'https://x.example/a.js' violates the following Content Security Policy directive: "script-src 'self'". The policy is report-only, so the violation has been logged but no further action has been taken.`;
    expect(consoleLine('https://web.example/', text)).toBe(
      `https://web.example/: script-src refused https://x.example/a.js; ${text}`,
    );
    expect(
      consoleLine('w (worker)', 'Refused to x Content Security Policy'),
    ).toBe('w (worker): Refused to x Content Security Policy');
  });

  /** What the watch records for a console line from tab 1's page, or from one of its workers. */
  const logged = (text: string, worker = false): ConsoleRefusal => {
    const where = `https://web.example/${worker ? ' (worker)' : ''}`;
    return {
      ...parse(text),
      tab: 'tab 1',
      worker,
      line: consoleLine(where, text),
    };
  };
  const loading = (what: string, address: string, directive: string) =>
    `Loading the ${what} '${address}' violates the following Content Security Policy directive: "${directive}". The policy is report-only, so the violation has been logged but no further action has been taken.`;

  it('report a refusal the page saw as an event and in its console once', () => {
    const v = violation({
      directive: 'script-src-elem',
      blocked: 'https://x.example/a.js',
    });
    const inline = violation({
      directive: 'script-src-elem',
      blocked: 'inline',
    });
    const both = logged(
      loading('script', 'https://x.example/a.js', "script-src 'self'"),
    );
    const inlineText = logged(
      `Executing inline script violates the following Content Security Policy directive "script-src 'self'".`,
    );
    expect(merge([v, inline], [both, inlineText, both])).toEqual([
      eventLine(v),
      eventLine(inline),
    ]);
  });

  it('keep a worker refusal of the same address as the page, so expecting the page one alone fails', () => {
    const address = 'https://y.example/';
    const page = violation({ directive: 'connect-src', blocked: address });
    const fromPage = logged(loading('connect', address, "default-src 'self'"));
    const fromWorker = logged(
      loading('connect', address, "default-src 'self'"),
      true,
    );
    const lines = merge([page], [fromPage, fromWorker]);
    expect(lines).toEqual([eventLine(page), fromWorker.line]);
    // A test expecting only the page's refusal still fails on the worker's.
    const expectedRefusals = [
      /^https:\/\/web\.example\/donate: connect-src refused https:\/\/y\.example\//,
    ];
    expect(
      lines.filter((line) => !expectedRefusals.some((r) => r.test(line))),
    ).toEqual([fromWorker.line]);
  });

  it('keep a console refusal from another tab, or of another address, that no event accounts for', () => {
    const page = violation({ directive: 'img-src' });
    const otherTab = {
      ...logged(loading('image', page.blocked, "img-src 'self' blob:")),
      tab: 'tab 2',
    };
    const otherAddress = logged(
      loading('image', 'https://other.example/p.gif', "img-src 'self' blob:"),
    );
    expect(merge([page], [otherTab, otherAddress])).toEqual([
      eventLine(page),
      otherTab.line,
      otherAddress.line,
    ]);
  });
});
