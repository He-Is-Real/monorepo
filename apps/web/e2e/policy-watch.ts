/**
 * Every e2e test imports `test` from here, never from '@playwright/test' (lint enforces it), so
 * every test on every device fails when the browser reports that the page policy refused, or
 * would refuse, a load (Joel, HDR-3 C and HDR-4 A). The watch is shared with the dev behaviour
 * suite: libs/policy-watch.
 */
export * from '@heisreal/policy-watch';
