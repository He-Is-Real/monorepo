# Housekeeping

Housekeeping is a small job that tidies up after the site. Things people do leave work that can't
happen at once: a replaced video can't be deleted while its upload link still works, an erased
person's files at Bunny or Clerk may fail to delete the first time, and a media job may need
sending again because Joel's PC was off. Housekeeping does that work later, on a timer, with the
smallest database login that can (`service:housekeeping`, whose permissions are in [libs/database/schema](../../libs/database/schema)).
The database itself refuses anything outside those rules, so a bug here can't delete the wrong
thing.

It is a Cloud Run Job (`housekeeping`, London), not a service: it starts, does its chores, logs
one line per chore and stops. OpenTofu sets it up: `infra/terraform/modules/gcp/housekeeping.tf`.

## Its three runs

| Run                | When (Europe/London)      | What it does                           | Why then                                                   |
| ------------------ | ------------------------- | -------------------------------------- | ---------------------------------------------------------- |
| `nightly`          | 03:30 every day           | every clean-up chore below, in order   | quiet hours                                                |
| `media-resend`     | 18:00 every day           | only sends unfinished media jobs again | Joel's PC (the media worker) is on then (Joel, 2026-11-07) |
| `media-resend-all` | only when started by hand | sends every open media job once        | workers back after a month or more away (CWA-7)            |

Cloud Scheduler starts the Job each time. The 03:30 trigger starts it as it is (the Job's own
setting is `HOUSEKEEPING_CHORES=nightly`); the 18:00 trigger starts the same Job with one
override, `HOUSEKEEPING_CHORES=media-resend`. Each trigger has its own Google account that may
start this Job only. No trigger starts `media-resend-all`: a developer or an agent does, with the
command in [docs/runbooks/media.md](../../docs/runbooks/media.md) ("Send every open job again").
The nightly run never resends, and the resends never delete.

## The chores

Each chore does at most `max_deletions` things per run (deletions; for the resend, sends), the
oldest first; the rest wait for the next run. `media-resend-all` is the one exception (below). One chore failing doesn't stop the next.

**Nightly, in this order:**

1. **`expired-request-keys`**: deletes the "this request was already done" keys once they expire,
   24 hours after they were written. Nobody resends a request that late. Tiny rows, so it may
   delete up to 20 × `max_deletions`. Its log shows a short hash of each key, never the key.
2. **`old-limit-logs`**: deletes the records the submission and upload limits count from
   (`submissionLog`, `uploadLog`) once they are over 7 days old and count for nothing. A person's
   next submission or upload deletes their own old ones too; this is for people who don't come back.
   Tiny rows, so it may delete up to 20 × `max_deletions`. Its log shows the records' ids, which
   are random.
3. **`never-agreed-accounts`** (Joel 2026-11-28): erases an account that never agreed to any
   version of the terms of use once it is 30 days old, the way "Delete my account" does: the
   account becomes an empty stub, its sign-in can't come back, and its Clerk account is queued for
   the next chore. No warning is sent. Someone who agreed to an older version is never erased
   here. Its log shows user record ids only.
4. **`pending-deletions`**: retries deletions outside the database that api-user couldn't finish
   or hasn't tried: an erased person's Bunny videos and Clerk account (the previous chore's too), and every deleted story's
   picture folder in the images storage. A failed try waits longer each time (1 hour, doubling, at
   most a week), so a stuck row never holds up the others. A picture folder is deleted one last
   time 10 hours 5 minutes after its story went (`fn::erasure::final_pass_after`), once any upload
   link signed before then has ended (the longest lasts 10 hours, MA4 D).
5. **`expired-drafts`**: deletes drafts nobody has touched for 6 months (186 days), the way a
   person deletes their own draft. Only drafts (never sent).
6. **`rejected-stories`**: deletes a rejected story 90 days after it was rejected (Joel
   2026-11-11), files included, the way a person deletes their own story.
7. **`abandoned-stories`**: deletes a story left in editing after it was sent at least once (sent
   back, its file unusable, or taken down to edit) once nobody has touched it for 186 days, by the
   drafts' clock. Pending, approved and hidden stories are never touched. Admins change both times
   on the Limits page (`/admin/limits`); the database holds the rule (`fn::story::deletes_at`).
8. **`orphan-videos`**: deletes story videos at Bunny that no story shows. Only videos titled
   with a story id and in no collection (so site videos and dev-seed's clips are never touched),
   made more than 48 hours ago, and named by no story or recent file record.
9. **`detached-files`**: deletes a video, audio file or picture its story stopped showing (replaced
   or removed), once no upload link for it can still be used (11 hours: the longest link's 10 and an hour to
   spare, `fn::upload::links_expire_after`), then its file record, with
   its transcript, captions and media jobs. Already gone counts as done. A file that couldn't be
   deleted keeps its record for the next night. Of a picture outside the stories' folders only the record goes.
10. **`media-retry`** (Part 1a, Joel 2026-11-10): opens a check job (reason `resent`) of the file
    of each story waiting for review, or taken off the site by the system (a `hiddenBySystem`
    entry, Joel 2026-11-14; never one a moderator hid), whose newest media job gave
    up on our side (never Bunny's final failure: that story went back to its owner) and has none
    open, while the file has given up at most 3 times (`fn::media::our_problem`): a new check on
    up to 3 nights. After that the moderators' list shows "a problem on our side" (a story off the
    site stays off, and is never deleted automatically). It also opens one, on any night
    and not counted as a try, for such a story's file that is still `processing` when its newest
    job ended in an answer over 4 hours ago and none is open: Bunny's last notice was lost
    (REQ-MOD-168). It sends nothing: the 18:00 resend sends the job that evening.
11. **`old-media-jobs`**: deletes media jobs 30 days after they ended, except those
    `fn::media::job_kept` keeps: every job of a story waiting for review or taken off the site by
    the system (Joel 2026-11-14: they go 30 days after it is decided, shown again or
    deleted, so its give-ups keep counting and its retries never start again). Open jobs are never
    deleted.

**18:00:** **`media-resend`** sends every media job that hasn't ended, and was last sent (or, if
never sent, written) over 12 hours ago, to its queue again (transcribe jobs to `transcribe-jobs`,
every other kind to `media-jobs`; TC9), and records the send.
A job sent the same evening isn't doubled; a duplicate is harmless anyway.

**By hand only:** **`media-resend-all`** sends every media job that hasn't ended to its queue
(as above) once, whatever its send count or age. It changes neither the job's last send time
(`sentAt`) nor its send count (`sends`; CWA-32, CWA-40), so the 18:00 resend and the moderators' list
read the job as if it never ran: a job marked "a problem on our side" keeps the mark, and a job the
next 18:00 resend would send anyway is sent then too, even a few hours after this run (harmless). It
sends them all in one run, reading `max_deletions` at a time, so `more` is always `false`. Instead of
the chore line it writes one wide event (`event: "job"`, `job.name: media-resend-all`) with the
same counts, its `ref`, `job.duration_ms`, the database's and Pub/Sub's timings and its outcome;
a failed send fails the event (`error.code: some_sends_failed`) but writes no `retry_limit` line,
because nothing runs it again by itself.

What each chore may touch is also enforced by the database: see the table permissions in
[libs/database/schema](../../libs/database/schema). The rules behind them are in
[docs/product/behaviour/data-kept.md](../../docs/product/behaviour/data-kept.md) (draft retention,
erasure) and [docs/product/behaviour/sharing.md](../../docs/product/behaviour/sharing.md) (upload
limits).

## Dry run and the per-run limit

Both are set in OpenTofu, per environment, in `infra/terraform/live/<env>/gcp/main.tf`
(`housekeeping = { … }`):

- **`dry_run`**: `true` means every chore only logs what it would do and changes nothing (the
  resend sends nothing). **Dev runs with `dry_run = false`** (Joel, 2026-11-07, once the media
  worker was built): dev holds test data only.
- **`max_deletions`**: at most this many per chore per run, 1 to 500 (dev: 50).

## Running it by hand and reading its log

```bash
# The nightly chores now:
gcloud run jobs execute housekeeping --region europe-west2 --wait
# Only the media resend now:
gcloud run jobs execute housekeeping --region europe-west2 --wait \
  --update-env-vars HOUSEKEEPING_CHORES=media-resend
# Every open media job once (when and how to check it: docs/runbooks/media.md):
gcloud run jobs execute housekeeping --region europe-west2 --wait \
  --update-env-vars HOUSEKEEPING_CHORES=media-resend-all
# The last runs' log: one JSON line per chore, with counts and ids only.
gcloud logging read 'resource.labels.job_name="housekeeping"' --limit 20
```

Each line says the chore, whether it was a dry run, how many it selected, deleted and failed
(for the two resends, `deleted` counts the jobs sent), whether more were waiting (`more`), and the
ids it acted on. `media-resend-all` writes the same counts on its wide event (above).

## If something looks wrong

- **A chore's `error`, or `failed` ids:** the next run tries again. The same ids failing night
  after night means a key or an outside service is broken; the chore's line says which.
- **`more: true` every night:** more is waiting than `max_deletions` allows; raise it in OpenTofu.
- **Videos, pictures, media jobs:** [docs/runbooks/media.md](../../docs/runbooks/media.md) ("Media
  ready", "Replaced and orphaned videos", "Replaced and orphaned images").
- **Setting it up or its accounts and keys:** [infra/terraform/README.md](../../infra/terraform/README.md),
  "Housekeeping".
