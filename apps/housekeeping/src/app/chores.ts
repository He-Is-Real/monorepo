import { expiredDraftsTask } from './drafts';
import { pendingDeletionsTask } from './erasure';
import { abandonedStoriesTask, rejectedStoriesTask } from './old-stories';
import { detachedFilesTask } from './files';
import { oldLimitLogsTask } from './limit-logs';
import {
  mediaResendAllTask,
  mediaResendTask,
  oldMediaJobsTask,
  ourGiveUpsTask,
} from './media-jobs';
import { captionsAtBunnyTask } from './captions';
import { neverAgreedAccountsTask } from './never-agreed';
import { expiredRequestKeysTask } from './request-keys';
import { oldSenderIpsTask } from './sender-ips';
import type { Task } from './tasks';
import { orphanVideosTask } from './videos';

/**
 * The nightly chores, run in this order: expired request keys, the submission and upload
 * logs' entries over 7 days old and story senders' IP addresses 30 days old (block list) first
 * (nothing depends on them), then accounts that never agreed to the terms of use, 30 days old
 * (RQ-58), before the queued deletions, so their Clerk accounts go the same night, then expired
 * drafts, rejected stories and abandoned stories before orphaned videos, so their videos are
 * orphans the same night; captions at Bunny put right (only published stories' videos keep any,
 * TC13), after the orphans are gone; the files stories stopped showing with their rows (whose media
 * jobs go with them), a new check of each waiting story whose media job gave up on our side (Part
 * 1a), then ended media jobs 30 days old, last.
 *
 * To add a chore: a Task in its own file, listed here, with the database permission it needs
 * for service:housekeeping (in libs/database/schema) and any secret granted to the housekeeping
 * service account in OpenTofu.
 */
export const CHORES: readonly Task[] = [
  expiredRequestKeysTask,
  oldLimitLogsTask,
  oldSenderIpsTask,
  neverAgreedAccountsTask,
  pendingDeletionsTask,
  expiredDraftsTask,
  rejectedStoriesTask,
  abandonedStoriesTask,
  orphanVideosTask,
  captionsAtBunnyTask,
  detachedFilesTask,
  ourGiveUpsTask,
  oldMediaJobsTask,
];

/**
 * Which chores a run does (HOUSEKEEPING_CHORES): `nightly`, the list above (03:30 London time);
 * `media-resend`, only sending unfinished media jobs again (18:00 London time, when Joel's
 * machine is on; Joel, 2026-11-07); or `media-resend-all`, sending every open media job once,
 * started only by hand (CWA-7; no trigger names it). The nightly run never resends.
 */
export const RUNS = {
  nightly: CHORES,
  'media-resend': [mediaResendTask],
  'media-resend-all': [mediaResendAllTask],
} as const satisfies Record<string, readonly Task[]>;
export type RunName = keyof typeof RUNS;
