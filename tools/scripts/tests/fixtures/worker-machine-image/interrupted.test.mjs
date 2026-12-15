// Run by worker-machine-image.test.mjs under node --test, never by the suite: a test run that
// starts a build (buildHoldingLock with the stand-in build, lock and folder from
// $WORKER_IMAGE_TEST, JSON) and waits until it is stopped. temp-folder.mjs is loaded as in every
// script test: its SIGINT handler is what makes Ctrl-C end the run through process.exit.
import { test } from 'node:test';
import { buildHoldingLock } from '../../../crap-report/worker-machine-image.mjs';
import '../../temp-folder.mjs';

test('builds until stopped', async () => {
  await buildHoldingLock(JSON.parse(process.env.WORKER_IMAGE_TEST));
});
