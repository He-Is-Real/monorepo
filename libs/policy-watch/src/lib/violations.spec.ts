import {
  consoleLine,
  eventLine,
  merge,
  quoted,
  type Violation,
} from './violations';

const POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline' https://js.stripe.com; img-src 'self' blob:; worker-src 'self' blob:";

const violation = (over: Partial<Violation>): Violation => ({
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

  it('report a refusal seen by both the page and the console once, and keep console-only ones', () => {
    const v = violation({
      directive: 'script-src-elem',
      blocked: 'https://x.example/a.js',
    });
    const both = `https://web.example/: script-src refused https://x.example/a.js; Loading the script 'https://x.example/a.js' violates the following Content Security Policy directive: "script-src 'self'".`;
    const inline = violation({
      directive: 'script-src-elem',
      blocked: 'inline',
    });
    const inlineText = `https://web.example/: Executing inline script violates the following Content Security Policy directive "script-src 'self'".`;
    const workerOnly = `https://web.example/ (worker): connect-src refused https://y.example/; …directive: "default-src 'self'"`;
    expect(
      merge([v, inline], [both, inlineText, workerOnly, workerOnly]),
    ).toEqual([eventLine(v), eventLine(inline), workerOnly]);
  });
});
