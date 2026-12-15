import { rmSync } from 'node:fs';
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter';

/**
 * Deletes the `error-context.md` Playwright writes for a failed test whose project records no
 * trace. It holds the page's text, which for staff can include the staff test account's address
 * (staff-session.ts), and no Playwright setting turns all of it off.
 */
export default class DropPageSnapshots implements Reporter {
  onTestEnd(test: TestCase, result: TestResult) {
    if (test.parent.project()?.use.trace !== 'off') return;
    for (const { name, path } of result.attachments) {
      if (name === 'error-context' && path) rmSync(path, { force: true });
    }
  }
}
