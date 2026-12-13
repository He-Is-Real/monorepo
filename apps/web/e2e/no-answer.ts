import { expect, type Locator, type Request } from './policy-watch';

// Shared by the tests of calls from the browser to web's own routes (REQ-ERR-005, REQ-ERR-010):
// the reference a call sent as its `traceparent`, and the one a message shows, so a test can check
// the message names the call our logs have.

/** The reference a call sent as its `traceparent` (the trace id, with dashes), or ''. */
export function sentReference(request: Request): string {
  const id =
    /^00-([0-9a-f]{32})-/.exec(request.headers()['traceparent'] ?? '')?.[1] ??
    '';
  return id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

/** The reference shown under a message in `within` (a UUID v7). */
export async function shownReference(within: Locator): Promise<string> {
  const value = within.locator('[data-reference-value]').first();
  await expect(value).toHaveText(
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  return (await value.textContent()) ?? '';
}
