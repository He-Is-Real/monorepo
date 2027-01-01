# Media runbook: stories hidden because of their media

Joel, 2026-10-23: an approved story stays approved when its media breaks. We get the media
loading again; we don't approve the story again.

## Contents

- What happens
- Find hidden stories
- Get a video loading again
- Media ready
  - Transcripts and captions
    - Captions at Bunny: only while the story is published
  - Send every open job again (media jobs stranded after a month or more without workers)
- The AI check's ratings
- Where uploads land
- Replaced and orphaned videos
- Replaced and orphaned images
- The Stream player

## What happens

- Processing records each video, audio file and image as `ready`, `processing` or `failed`,
  with its size and duration: for video and audio, the media-ready step below (the result
  writer, signed in as `workflow`); for pictures, the picture check at submit (api-user reads the
  file's first 40 bytes and marks it `ready`; see "Picture check at submit" below) and later
  M7's scanning.
- If an approved story's video or audio file becomes `failed`, the database sends the story back to
  its owner in the same write, who sees "Needs a new file" (REQ-MOD-102).
- A story is sent without waiting for Bunny. If Bunny's length then turns out to be over the owner's
  limit while the story waits for review, the database makes the file `failed`, keeps its
  `lengthSeconds` and sends the story back in the same write, with `unusableReason: 'too_long'`
  (REQ-MOD-162). The job still ends `applied`: no `render` or `transcribe` job follows, and no
  later answer makes that file usable (REQ-MOD-164). A rejected story's file is judged the same way,
  but the story stays rejected; put back in the queue, it goes back to its owner in that write
  (REQ-MOD-166, REQ-MOD-167). The file's real size (`realSizeBytes`) is judged in the same way, with
  `unusableReason: 'too_big'` (REQ-MOD-180 to REQ-MOD-184). A `failed` file that still has its
  `lengthSeconds` was too long; one with a `realSizeBytes` but no `lengthSeconds` was too big; one
  Bunny couldn't process has neither.
- If an approved story's media otherwise stops being ready (it is checked again, or it loses its
  size or duration), the database hides the story in the same write: it adds a `hidden` entry
  (by the system) to the story's status log, so the public site and API no longer show it. Its
  owner sees "Not on the site right now" (REQ-PRO-003).
- When the same media is `ready` again with its size and duration, the database publishes the
  story again in the same write (an `approved` entry by the system). It keeps its first
  `publishedAt`. Nobody has to approve it again.
- The approval's status entry keeps what the moderator reviewed (`reviewedMediaFile`,
  `reviewedImageFile`: the story's file rows); the hide's entry says why (`hiddenReason`)
  and since when. Nobody can write either by hand.

Two cases don't come back on their own:

- **The media changed** (the story points at another video or audio file, or another picture,
  than the approval reviewed). A moderator approved the old media, so the new one needs a
  moderator's review. The list below shows `mediaChanged: true`. This also hides a story that
  was still public.
  A new thumbnail of the same file doesn't count: re-encoding often picks another frame, and
  the story comes back with it. So re-encode a broken video. Don't upload it again (a new Bunny
  video id).
- **The story is no longer approved** (taken down to edit, or a moderator's decision since). A media fix
  only brings back a story the system hid, and only while the person still has a testimony
  consent. A story that wasn't public when its media broke is never hidden or published by a
  media fix.

## Find hidden stories

On api-admin's database login (or as a developer on dev):

```sql
RETURN fn::story::hidden_by_media();
```

Each row has the story's `id`, `slug`, `title`, `primaryFormat`, `hiddenSince`, `problem` (what is
still not ready, or none) and `mediaChanged`. Oldest first. There is no history of hides and
republishes (Joel, 2026-11-05: no audit log).

## Get a video loading again

1. Find the story's Bunny video id: `SELECT record::id(mediaFile) FROM story:<id>`.
2. Look at it in Bunny Stream:
   `tools/scripts/tf.sh bunny-cli stream videos show <video id> --library <library id>`.
   The status and encode progress show what went wrong.
3. Re-encode it with the library's settings:
   `tools/scripts/tf.sh bunny-cli stream videos encode <video id> --library <library id>`.
   Bunny re-encodes only from a kept original, so this works only for videos uploaded since the
   library keeps originals (2026-11-17).
4. If it still fails, contact Bunny support (dashboard → Support) with the library id and video
   id. Never send the person's story text or other personal data.
5. When Bunny has encoded it, processing records it `ready` with its size and duration, and the
   story comes back by itself. Check that `fn::story::hidden_by_media()` no longer lists it.

Images live in the images storage zone (`heisreal-dev-image-store` in dev). If an image fails, check the file at its path there (`SELECT record::id(image.file) FROM story:<id>`).
When processing records it `ready` again, the story comes back.

Until the media worker runs (below), nothing marks media as not ready, so nothing is hidden.

## Media ready

How a video or audio file becomes `ready` (M2 plan item 13; design:
`project/context/research/media-worker-final.html`; OpenTofu: `infra/terraform/modules/gcp/media.tf`):

1. Bunny posts each video event to api-user's `POST /v1/webhooks/bunny` (the library's webhook
   address, set in the bunny root). api-user checks Bunny's signature (the library's read-only
   key, `bunny-stream-readonly-key`) and, for "finished", "failed" or "deleted", **writes a
   check job to the `mediaJob` table first** (or adds the reason to the file's open check job:
   one open job per file and kind), then sends `{ jobId, kind, videoId, eventId }` on the
   Pub/Sub topic `media-jobs` (ordering key: the story's id), then records the send (`sentAt`,
   `sends`). It answers 200 once Pub/Sub has it, 503 otherwise (Bunny retries for about 4 hours;
   the job stays in the table either way), 401 for a bad signature.
2. The media worker (`apps/media-worker`, with Dapr beside it, on the Raspberry Pi worker machine or a developer's machine; below) pulls
   the job from the `media-worker-media-jobs` subscription, asks Bunny itself for the video's
   status, size, length, thumbnail and title with the library's read-only key, and calls the
   result writer directly, signed in as the `media-worker` Google account:
   `POST /v1/media-jobs/<job id>/answer` (worker.yaml). Bunny still encoding answers `encoding`,
   Bunny's error or failed upload `failed`, and no such video at Bunny (404) `gone`.
3. The result writer (`apps/workflow`, the Cloud Run service `workflow`; only `media-worker` may
   call it) asks Bunny for the real size of a `ready` file that a person uploaded (the call in "Size
   check at submit" below, 10 seconds at most; never for a picture video, which gets its recording's
   saved size). It then writes the video's `storyFile` row as `service:workflow` and ends the job, in one
   transaction: `applied` (the answer is saved), `stale` (an answer that reached the writer later
   is already in: `storyFile.checkedAt`) or `gone` (the story no longer shows that file, or the
   video's title isn't the story's id). The database then hides or shows the story again as
   above. A `failed` answer (Part 1a, Joel 2026-11-10) is believed only once the writer asks Bunny
   itself (library key) and Bunny says failed too, else the reply is "try again later". A
   confirmed failure is final at once (Joel 2026-11-17: no automatic re-encode): the file
   becomes `failed`, the job `gave_up` with `errorType` `file_unusable`, and the database sends the
   story back to its owner ("Needs a new file"); a published story leaves the site. A
   `gone` answer (Bunny has no such video) leaves the file `processing` and ends the job
   `gave_up` with `errorType` `other`. Its log is one `event: "job"` per call, ids only, with the
   worker's reference; the worker writes one per delivery to Cloud Logging too
   (`docs/runbooks/logs.md`, "Media jobs").
4. If the worker can't do a job it calls `.../failed` with a short code: `bunny_unreachable`
   (no answer, a timeout, Bunny's 5xx or 429), `bunny_refused` (Bunny refused the read-only key),
   `bunny_error` or `bunny_bad_reply` (an answer it can't use), `bunny_facts_missing` (finished,
   but without a size, length, thumbnail or title), `bunny_unknown_status`, `key_unavailable` (the
   read-only key isn't readable), `answer_rejected` (the writer refused the answer: malformed, or
   its video isn't the job's) or `worker_error` (the worker's own unexpected error); a `render`
   job's codes are below. Every answer and
   failure carries the job's video id, and the writer refuses one that isn't the job's video
   (400 `video_mismatch`; Joel, 2026-11-08).
   The writer counts it on the job (`failures`, `lastError`): under 3 it says "try again" and the
   queue redelivers the job later; at 3 the job ends as `gave_up` (with a `retry_limit` ERROR line,
   `what: media_job`) and the story's later jobs carry on. If the writer can't be reached at all,
   the worker leaves the job in the queue and it comes back later, three tries at most (below). There are no dead-letter queues (Joel, 2026-11-07): the table is the record.

**Bunny gave no real size (REQ-MOD-185):** the check job fails with `bunny_size_missing` (no size
yet, too many calls, or no answer) or `bunny_refused` in `lastError`, and nothing is written: the file
isn't `ready`. It has the usual retries: three tries, then a new check each night for 3 nights while
the story waits for review; a draft's file is checked again when the story is sent. If every check
fails this way, see "Size check at submit".

### Audio picture videos

An audio story is shown as a video of its picture (or the site's default waveform picture,
`apps/media-worker/assets/default-audio-background.jpg`) with its sound (Joel, 2026-11-07:
`project/context/research/audio-picture-video.html`):

1. Jobs: a check that finds an audio file ready leaves it `processing` and opens a `render` job;
   so does an audio story's picture being changed or taken off while it can be edited (the
   database writes that job, and api-user sends it). Sending a video or audio story for review
   writes a check of its file (reason `submitted`), so a moderator never approves before the
   worker has looked.
2. The worker calls `POST /v1/media-jobs/<job id>/upload-pass`. The writer decides in one
   transaction: `gone` (the story no longer shows that audio file), `stale` (its sound isn't ready
   yet, it failed, or it is already a picture video made with the story's picture now) or
   `render`. For `render` it makes one new Bunny video titled with the story's id (or reuses the
   one an earlier try made: `mediaJob.madeFile`) with the full library key, which never leaves
   Google Cloud, and answers a TUS pass for that one video, valid an hour, and a 10-minute link
   to the picture. The picture video's row waits that hour before approval
   (`fn::upload::worker_pass`), as no person ever has a link for it.
3. Holding its render slot, the worker reads Bunny's largest MP4 copy of the audio file. Just
   before each download it asks `POST .../sound-link` (`{ videoId, height }`) for a link to that
   one MP4 copy (Joel, 2026-11-08, single-file links on a need-to-use basis). The writer signs
   it with the sound zone's token key (`bunny-sound-token-key`, readable by the writer only),
   valid 2 minutes, on `heisreal-dev-sound.b-cdn.net`: a pull zone over the library's storage zone
   with no cache, so it always reads the stored file, never an old copy (Bunny's Stream CDN keeps
   copies for up to 30 days). A copy that isn't there (404) means a new link for the next size;
   a link is never asked for up front, kept or used twice. The worker holds no key to Bunny's
   storage. It then downloads the picture, checks it really is a WebP (the default is a JPEG), and
   runs ffmpeg with each input's format named and local files only (so no uploaded file can
   make ffmpeg read anything else): one frame a second, the picture's own shape at most 1280 px
   on its longer side, the sound copied unchanged, every tag dropped. Files live in a folder of
   their own under `$XDG_RUNTIME_DIR` (memory) and are removed when the job ends. It uploads the
   result with the pass and calls `.../rendered`.
4. The writer, in one transaction: adds the new video's `storyFile` row (`renderOf`: the audio
   file; `thumbnailOf`: the picture it was made with), moves `story.mediaFile` to it only while
   the story still shows the audio file (no new edit number; the audio file is detached and the
   nightly clean-up deletes it at Bunny), opens a check of the new video (reason `rendered`) and
   ends the job. The check then works like any other, and the story is approvable once it is
   ready.

A video's own picture is set at Bunny by the writer, once Bunny has processed the video (TL2,
`apps/workflow/src/app/video-picture.ts`). Submit only checks the picture's file. Asked before the
video is processed, Bunny answers yes but keeps a broken picture for good.

When the writer applies a `ready` answer for the video of a sent story (any state but `editing`)
that isn't too big or too long:

1. It asks Bunny nothing when `thumbnailOf` is already the story's picture and Bunny still names the
   file recorded in `thumbnailPath`. With no picture and Bunny's untouched `thumbnail.jpg`, it only
   records that name.
2. Otherwise it calls Bunny's "set thumbnail" with a link to the picture, or `thumbnail_1.jpg`
   (Bunny's own frame) when there is none, and reads the video back. Bunny must name a new file:
   every picture set gets a new `thumbnail_<random>.jpg`.
3. It writes `ready`, `thumbnailOf` and `thumbnailPath` (`<video id>/<file name>`) together. If the
   story's picture or video changed meanwhile, nothing is recorded for the old one and the worker
   tries the job again. A Bunny call that failed for the old one counts no failure (REQ-SHR-185).

All of Bunny's calls get 20 seconds together. The link lasts 15 (`BUNNY_PICTURE_LINK_SECONDS`), or
less when Bunny's first answer was slow: it always ends before the 20 are over, so a
call the writer gave up on can't fetch the picture later: Bunny refuses an expired link with "Origin
returned HTTP 403" and leaves the thumbnail as it was. The worker waits 50 seconds for the writer.

**"The picture changed at Bunny"** (api-admin logs `Video <id>: Bunny shows another picture than
the one recorded; approval refused`): a moderator's approval or Show again (the
story stays hidden) found Bunny showing another
thumbnail file than the video's `thumbnailPath`. Usually a picture the writer gave up on
reached Bunny late. Nothing to fix by hand: the moderator sends the story
back and the person sends it again; its check then sets the picture at Bunny again and records it. Approve
anyway can't skip it. `Couldn’t check video <id>’s picture at Bunny before approval` means Bunny
didn't answer (10 seconds) or has no such video: the moderator tries again later; if it persists,
check Bunny's status and api-admin's Bunny Stream key.

**"This story changed since you opened it"** with `error.type` `ReviewedFileChanged` on the
decision's event: the video, audio or picture file at Bunny isn't the one the review page showed
(REQ-MOD-158), by Bunny's `originalHash` for a video and the images zone's `Checksum` for a picture.
The page reads the story again, so the moderator reviews the new file. If it is refused every time,
look at the file at Bunny: a video that isn't finished (`status` 4) or has no `originalHash`, or a
picture with no `Checksum`, can't be approved.

**Bunny didn't take a video's picture:** the check job fails with `bunny_unreachable`,
`bunny_refused`, `bunny_error` or `bunny_picture_not_shown` (Bunny named no new thumbnail file) in
`lastError`, and has the usual retries: three tries, then a new check each night for 3 nights.
The story stays waiting for review and can't be approved. If it happens to everyone, check
Bunny's status and the writer's `BUNNY_IMAGES_*` settings and images token key. Bunny answering
`Origin returned HTTP 403` means the images pull zone refused the link (15 seconds at most): Bunny took longer
than that to fetch it, or the signing machine's clock is off by more than a few seconds.

**A removed picture showing on a published video** (accepted as known, Joel, 2026-11-17):
Bunny downloaded an earlier picture in time but saved it more than 20 seconds later, after
the person had removed or changed it and sent again. Take the story down (Hide); the person sends
it again, and its check sets the picture at Bunny again and records it; then approve as usual.

A render job's failure codes: `source_gone` / `source_not_ready` (Bunny no longer has the audio
file, or hasn't finished it), `source_missing` (no MP4 copy in storage: is the library's MP4
fallback on?), `source_unreachable`, `sound_rejected` / `sound_malformed` (the writer refused the
sound link, or answered one for another file),
`picture_unreachable`, `picture_not_webp`, `picture_too_big` (its WebP header says it is over
4096 px on a side; refused before ffmpeg decodes it), `too_large` (a download, or ffmpeg's output
reaching its 2 GB `-fs` limit), `ffmpeg_missing` (install ffmpeg),
`render_failed` (ffmpeg's exit code; its output is kept out of the log, as it can name files),
`upload_refused` / `upload_unreachable` (Bunny's upload), `pass_rejected` / `pass_malformed` (the
writer refused, or answered a pass the worker can't use), and the writer's own `bunny_refused`,
`bunny_unreachable`, `bunny_error`, `bunny_bad_reply`, `key_unavailable` and `picture_unsafe` (it
couldn't make the video or sign a link). A video made for a job that then gave up is deleted by the nightly
clean-up once it is 48 hours old at Bunny (counted from the Bunny video's creation, not from
when the job gave up; an open job's video is kept).

The worker renders one picture video at a time. A render job that arrives while another renders
isn't kept waiting on the machine: it goes straight back to the queue (its job event's `job.step` `busy`, RETRY),
which redelivers it 10 seconds to 10 minutes later, and only the job that has the render slot asks
the writer for its upload pass and picture link, and then for each sound link just before its
download, so all are fresh when they are used. Check
jobs never wait behind renders. ffmpeg uses at most two threads, so a render never takes over Joel's machine.
ffmpeg's picture decoder also refuses anything over 4096 × 4096 pixels (`-max_pixels`, in case a
WebP's frame claims more than its header), and `-xerror` makes it stop at the first decoding error
(`render_failed`) instead of retrying a looped picture until its 15-minute timeout.

### Transcripts and captions

A video or audio story's transcript and captions (TC1 to TC8; rules in
`docs/product/behaviour/transcripts.md`):

1. When the writer applies a check that finds the file ready while its story waits for review,
   and the file has no transcript, the database opens a `transcribe` job of it
   (`storyFile_transcribe`; reason `submitted`). For an audio story that is its picture video, the
   file the story plays. The writer sends it after the answer's transaction, on the topic
   `transcribe-jobs` (TC9; every other kind goes on `media-jobs`), so a long transcription never
   holds back the story's checks and renders.
2. A worker with transcription on ("Transcription on or off" below) pulls it from the
   `media-worker-transcribe-jobs` subscription. The worker takes its transcribe slot (one at a time; a second job goes back to the queue,
   `busy`, not counted), asks `POST .../sound-link` for a 2-minute link to the smallest MP4 copy
   (no pass needed), downloads it to its job folder, runs the recogniser, turns the segments into
   paragraphs (`transcript-rules.ts`) and the captions into WebVTT with every word, checks both
   (`libs/contracts/src/transcript.ts`) and calls `POST .../transcript`.
3. The writer checks them again, then stores the paragraphs as the file's `transcript` and the
   captions as its `captions` (`{ language, vtt }`, TC16; our services read them, nobody else)
   and ends the job `applied`, in one transaction. A story already published (an Admin
   approved it anyway) gets its captions at Bunny at once; any other gets none there.

**A new upload for the same file** (REQ-TRN-027, REQ-TRN-028). Bunny sends status 7 when an upload
finishes: for every upload to a video, the first and any later one, and not when it encodes a video
again (tried on dev, 17 December 2026). If the file has a transcript, or an open transcribe job, of
an older upload, api-user calls `fn::media::new_upload`: one write ends the open job (`stale`), takes
the transcript and captions off and opens a new transcribe job (reason `bunny_uploaded`). Then
api-user deletes the captions at Bunny. The job waits unsent until the "finished" check's answer
sends it; if that check was answered first, api-user sends it at once; if "finished" never comes, the
18:00 resend sends it. A notice is late or repeated, and changes nothing, when a transcribe job was
queued after its `Timestamp` (the same on every delivery). The new job opens even when the file's
retries are used (`mediaJob_rules`): it is not a retry, and the file must never be left with neither
words nor a job. An audio story plays its picture video, so a new upload for the recording after
that is made changes neither what it plays nor its transcript.

#### Captions at Bunny: only while the story is published

TC13 to TC16 (owner, 15 December 2026). Bunny serves a video's caption file at
`https://<stream host>/<video id>/captions/<lang>.vtt` to anyone with the video id, with no
token: its player can't sign caption requests (tried on dev, 14 and 15 December 2026). So the captions live in our database
and are at Bunny only while the story is published (REQ-TRN-022). The service that changes the
story does it in the same request, after the change is saved (TC14 A: no service calls another;
`libs/story-cards/src/lib/captions.ts` and `captions.store.ts`, with the library key each
already holds):

| When                                                                                                      | Who                 | At Bunny                                                          |
| --------------------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------------------------------------- |
| Approve, Approve anyway, Show again                                                                       | api-admin           | delete every other language Bunny lists, then upload the captions |
| Send back, Hide, Reject (any moderator decision that leaves the story unpublished)                        | api-admin           | delete every language Bunny lists                                 |
| The owner presses Edit                                                                                    | api-user            | delete every language Bunny lists                                 |
| A transcript arrives for a published story                                                                | the writer          | as Approve                                                        |
| A new upload arrives for a file with a transcript                                                         | api-user            | delete every language Bunny lists                                 |
| A media answer hides or shows a published story again (`hiddenBySystem`, `shownBySystem`, `fileUnusable`) | the writer          | as Send back, or as Approve                                       |
| Deleting a story or an account                                                                            | api-user, api-admin | the whole video goes                                              |
| Every night (chore `captions-at-bunny`)                                                                   | housekeeping        | puts every story video right (below)                              |

Each reads the story as it is now (published, still using that file), so the step is the same
whichever change ran it, and running it twice does nothing more. After every upload the
uploaded video's file and story are read again: if a Hide, Send back or an Edit that replaced
the video was saved while the upload was in flight, that video's captions are deleted at once
(a window of one read is left; the nightly chore is the backstop). **If that read fails, the
captions are deleted too**: they may be at Bunny only while the story is known to be published.
A published story then has no captions until the nightly chore puts them back, so it is reported
as a failure (`captions.failure_code: "db_unavailable"`, with `captions.delete_failure_code` when
the delete failed as well). The read that comes before any change at Bunny is treated the same
(TC18 A): if it fails after a Send back, Hide, Reject, Edit or a media answer that hid the story or
may have, the video's captions are deleted and the failure is reported. After an Approve, a Show
again, a new transcript or a media answer that left the story published, a failed read deletes
nothing.

**Bunny's CDN never caches a caption file** (TC17 A), and tells browsers not to either
(`max-age=0`): the edge rule `captions_never_cached` on the Stream pull zone
(`infra/terraform/modules/bunny`) matches `.vtt`, so each request reads Bunny's storage
(`cdn-cache: BYPASS`). A deleted file stops being readable about a second later, and a replaced one
shows at once (measured 2026-12-16). Nothing is purged (D51: a purge needs the account key, which no
service holds). **Without the rule, a file someone has fetched stays readable for up to 30 days after
it is deleted**, so removing or disabling it at Bunny is a leak, not a slowdown; the first test below
then fails. Two tests check that captions come and go, and print how long they take, in Bunny's
storage and as a viewer fetches them: a quick one after every deploy, and the full one a developer
runs after a change to any of this (`apps/dev-seed/README.md`, "The full caption test").

**A failure never undoes the change** (TC15 B). Unreachable or busy Bunny is tried 3 times in
all, and a database read that fails counts as a failure too; then the request's event has `captions.outcome: "failed"` and one ERROR line
`event: "retry_limit"`, `retry.what: "captions_at_bunny"`, `retry.id` the video id,
`then: "nightly_cleanup"`. The nightly chore `captions-at-bunny` reads Bunny's paged video list
(each video lists its caption languages), and for each story video that is wrong (captions while
its story isn't published, or a published story's video missing its captions or holding another
language) reads that file and story again and puts Bunny right: one ERROR line per repair
(`task: "captions-at-bunny"`, with the `captions` fields), since something earlier failed to do
it. A repair that fails is a WARNING line with the same `captions` fields (timings,
`failure_code`), is counted in the chore's own ERROR line and is tried the next night. Videos no story
file names (site videos) are never touched.

**The owner's figures.** Every change is timed on its event (`captions` group): `list_ms`,
`delete_ms`, `upload_ms`, `duration_ms` (the whole change, every try), `listed`, `deleted`,
`uploaded`, `outcome` (`ok`, `unchanged`, `video_gone`, `failed`), `reason` (`moderation`, `edit`,
`transcript`, `media_job`, `nightly`), and `slow: true` over 1 second. The owner (TC13): "log the
metrics - if this takes longer than 1 second then we will need to consider a job instead of an
internal api endpoint to trigger this on the server." In Axiom, `captions.duration_ms` over 1000
is that signal: report it to the owner. A slow change is a WARNING only where it is its own line
(outside a request); inside a request it is the `slow` field on the request's event.

**The recogniser.** Parakeet TDT 0.6B v3, int8 (PTR1), part of the worker image
(`ghcr.io/he-is-real/media-worker`, CWA-31; `apps/media-worker/image/`): Python 3.12, onnx-asr
0.13.0 and onnxruntime 1.32.0 as in the Pi test, the Silero voice detector, and the model files
pinned by Hugging Face revision and checksum (`apps/media-worker/recogniser/`). The worker runs
`recognise.py` once per job as a child process in a network namespace of its own with nothing in it
(`RECOGNISER_SCRIPT`, `src/parakeet.ts` `ParakeetRecogniser`). It prints the timed segments, cut to
caption size as in the Pi test, and the language, guessed from the words among Parakeet's 25
languages (Parakeet reports none). CI builds the worker image for PCs and the Pi and tests each on a
spoken sentence (`recogniser/smoke-test.sh`, `.github/workflows/worker-os.yml`). The model is
NVIDIA's, under the Creative Commons Attribution 4.0 licence.

Until a worker with transcription on runs, transcribe jobs wait on `transcribe-jobs` (31 days) and
in the table. The 18:00 resend sends them on three evenings, and after that only the hand-run
`media-resend-all` ("Send every open job again" below). Once one runs, send every open job again
to transcribe the stories that waited. Until its file has a transcript, only an Admin can approve a
story (Approve anyway; TC21). Open transcribe jobs never show "a problem on our side". A transcribe job that reaches a worker with transcription off all the same
(one sent on `media-jobs` before the topics were split) is marked taken without calling the writer
(job event `job.step` `transcription_off`): it stays open in the table, and the resends send it to
`transcribe-jobs`.

#### Transcription on or off

TC9: transcribe jobs name no machine. Any media worker with `TRANSCRIBE_ENABLED=true` pulls
`transcribe-jobs` as well as `media-jobs`, and whichever such worker pulls a job first takes it.

- **The Pi** (the always-on worker in dev): its worker starts at power-on, once the machine is
  enrolled, with transcription on (`docs/runbooks/worker-os.md`, "The media worker", which also
  says how to turn it off).
- **The PC image** (`worker-os-pc`, on a developer's own PC or as a virtual machine): its worker takes no jobs
  at all until a person starts it, and then has transcription off unless they turn it on (CWA-44;
  the commands are in "The media worker").
- **A developer's PC** (`tools/scripts/media-worker.sh`): always off. Dapr has no `transcribe-jobs`
  component (`apps/media-worker/dapr/transcribe/`) and the worker asks for `media-jobs` only, so it
  never pulls a transcribe job.
- **Turn it on by hand on a PC** (only to test or to reproduce a bug [SFD-9]):
  run the PC image on your own PC or as a virtual machine, and turn transcription on there
  (`docs/runbooks/worker-os.md`, "Run the PC image as a virtual machine" and "The media worker").
  While both the Pi and the PC have it on they share the jobs, first come first served.
- Any value but `true` or `false` stops the start-up. A worker with it on whose recogniser can't
  run refuses to start too, so it never takes jobs only to fail them. If the recogniser can't be
  started later, a job is not failed: it goes back to the queue for any worker with transcription on
  (job event `job.step` `recogniser_unavailable`, outcome `error`, three times at most from one
  worker, then left open for the resends). Restart the worker after fixing it.
- How many wait: `subscription/num_undelivered_messages` of `media-worker-transcribe-jobs` in
  Cloud Monitoring.

Its failure codes: `recognition_failed` (the recogniser stopped with an error or ran over 4
hours), `no_speech` (nothing left after the
transcript step: music or silence), `transcript_invalid` (over the transcript's limits: 200,000
characters, 10,000 in one paragraph), the render's `source_*` codes for the sound, `answer_rejected`
(the writer refused the answer). Bunny's caption calls are never the job's failure (above). At 3 failures
the job gives up like any other; nothing retries it at night (the nightly retry opens checks
only). Sending the story for review again with the file ready opens a new one.

### Running the media worker

On the worker machines the worker runs from the worker image, started by systemd
(`docs/runbooks/worker-os.md`, "The media worker"): by itself on the Pi, by hand on a PC. What
follows is the same worker run on a developer's machine with `tools/scripts/media-worker.sh`,
against dev, only while they run it. It reaches out to
Google and Bunny; nothing can reach it (it and Dapr listen on 127.0.0.1 only; the worker refuses any call without the secret Dapr's sidecar sends, `APP_API_TOKEN`, and the sidecar offers only its health check, behind its own `DAPR_API_TOKEN`; both new each run, so neither another program nor a web page can hand it a job). It never touches
the database, holds only Bunny's read-only key (read from Secret Manager while it runs), and writes
nothing to disk. Uploads use a one-hour pass for one video that the writer signs, and it reads an
audio file's sound through a 2-minute link to that one file, asked for just before the download. Dapr is used for its Pub/Sub part only: no state store, no
actors, no control plane.

**What it needs (once):**

- The machine enrolled (see "Worker identity" below): `tools/scripts/worker-identity.sh enrol
<machine>`. No gcloud login is needed to run the worker after that.
- Dapr's runtime: `mise install` (the pinned `dapr` CLI), then
  `dapr init --slim --runtime-version 1.19.1` (puts `daprd` in `~/.dapr/bin`; no Docker).
- ffmpeg 6 or later with libx264, from the system's packages (for audio picture videos); the
  script checks the version and the encoder and refuses to start without them.
- The repo's packages: `pnpm install`.

**Start:** `tools/scripts/media-worker.sh` from the monorepo. It builds the worker, checks the
machine's certificate is there and still valid, and starts the worker and Dapr's sidecar
together. The worker first checks that Google signs it in as `media-worker` and stops otherwise.
Its log is one JSON line per job, ids and short codes only (`answered` with the answer and the
writer's outcome, e.g. `ready:applied`; or `failed` with the code), plus `identity_renewed` or
`identity_renewal_failed` for its certificate. **Stop:** Ctrl+C (either part stopping stops both).

**Its logs in Axiom:** the script also gives the worker the Axiom settings, so every line goes to
Google's `media-worker` log and to Axiom's `heisreal-dev`. Each job is one `event: "job"` with
`job.duration_ms`, and the result writer adds its own for each call. While the worker isn't running,
or nobody uploads a video or audio story, there are no job events at all: the Jobs dashboard is
empty, not broken. To check it end to end:

1. Start the worker (`tools/scripts/media-worker.sh`) and leave it running.
2. In Axiom: `['heisreal-dev'] | where ['service.name'] == "media-worker" | sort by _time desc | take 5`
   shows its `started` line within a minute. None, but Google has it: read the worker's start-up
   lines for `Logs go to stdout only, not to Axiom` or a token warning.
3. Share a video or audio story on dev. A minute or two later:
   `['heisreal-dev'] | where event == "job" | project _time, ['service.name'], ['job.name'], outcome, ['job.duration_ms']`.

How it signs in: with the machine's own certificate (Joel, 2026-11-08). The identity
directory holds Google's standard `external_account` credential configuration for a certificate;
the script points `GOOGLE_APPLICATION_CREDENTIALS` at it, so Dapr's GCP component and the worker
(Secret Manager, and the ID token it calls the writer with) get 1-hour Google tokens as
`media-worker` by themselves, over mTLS with the current certificate.

### Worker identity

Each worker machine has a certificate from our own authority, a Cloud KMS key in London that
never leaves Google. Google trusts only that authority (a workload identity pool), and only for
names in `worker_identity.machines` (`infra/terraform/live/dev/gcp/main.tf`); each such name may
act as `media-worker` and nothing else. Google has no way to cancel one certificate, so short
lifetimes are the safety net.

- **Renewal (automatic):** while it runs, the worker makes a new key every 6 hours
  (`IDENTITY_RENEW_HOURS`), proves its current certificate to `cert-signer` (Cloud Run; only
  `media-worker` may call it) by signing the request with the current key, and gets a certificate
  for the new key with the same name, valid 24 hours (`worker_identity.certificate_lifetime_hours`).
  Only the newest certificate issued for a machine may renew ("newest only"; Joel,
  2026-11-09): `cert-signer` keeps each machine's newest serial in one small object in a private
  London bucket (`<project>-worker-certificates`, only `cert-signer` may use it). If a copy of the
  certificate and key renews first, the real worker's next renewal is refused and it logs
  `identity_renewal_failed` saying so; `cert-signer`'s log says "not the newest certificate for
  <machine>: possible copy; cancel and enrol a new name". Do exactly that (below).
  A lost answer doesn't strand the machine (Joel, 2026-11-09): the worker saves its new
  key (`keys/pending.pem`, owner-only) before asking and asks again with that same key until a
  certificate for it is installed; `cert-signer` keeps the newest certificate itself, the hash of
  its key and the serial it replaced, and answers such a retry with that same certificate
  (`certificate_replayed` in its log; nothing new is signed). Any other key is still refused.
  `503 signing_unavailable` means Cloud KMS or the records bucket is down: the worker waits and
  tries again.
  The certificate and key live in one file at a fixed path (`keys/current.pem`); the new pair is
  renamed over it, so the old key is deleted in the same step and Dapr's sidecar (which keeps the
  path it read at start-up but reads the file again for every sign-in) follows without a restart.
  Google's libraries read the certificate and the key with two separate reads, so a sign-in at
  the very moment of the swap can pair the old certificate with the new key and fail once; the
  worker's own sign-in tries again at once, and Dapr's Pub/Sub connection reconnects on its own.
  A certificate shorter-lived than the interval is renewed in the last quarter of its life
  instead. A failure logs one `identity_renewal_failed` line, whose `code` says whether Google, the
  signing service or the network failed, and tries again after 1, 2, 4 … up
  to 30 minutes, sooner if the certificate would expire first, for as long as it takes; from the
  third failure in a row the line also carries the shared `retry_limit` fields
  (`what: worker_certificate_renewal`, `then: keeps_trying`). `IDENTITY_RENEW_HOURS` above 596
  (Node's longest timer, about 24.8 days) stops the worker at start-up.
- **Checking Dapr still follows renewals** (after a Dapr upgrade: `go version -m
~/.dapr/bin/daprd | grep go/auth`, then move `apps/media-worker/compat/go-auth/go.mod` to that
  version): `pnpm nx run media-worker:compat-test`, local only (needs Go and openssl). It runs
  Google's Go client at daprd's version against a fake token service through two renewals.
- **Where it lives:** `$XDG_STATE_HOME/heisreal/worker-identity` (normally
  `~/.local/state/heisreal/worker-identity`; `WORKER_IDENTITY_DIR` overrides it), a directory
  only its user can open, every file readable by that user only. Never copy it to another machine.
- **Enrol a machine by hand** (first time, or after it was off longer than the lifetime; a church
  machine running the worker image enrols itself instead: docs/runbooks/worker-os.md,
  "Enrolment"): add `"<name>" = {}` to `worker_identity.machines` and apply gcp, then on that machine, signed in to gcloud as a
  developer: `tools/scripts/worker-identity.sh enrol <machine>`. It makes the key on the machine,
  has the KMS key sign a certificate for it (with your login, an owner's right; no key file
  anywhere), records it as the machine's newest (so any older copy can't renew any more), and
  writes the identity directory. Then start the worker.
- **A renewal refused as "not the newest" (a possible copy):** cancel the name (below) and enrol the machine under a **new** name (e.g. `joel-pc-2`:
  add it, apply gcp, enrol). Not the same name: a copy's certificate would still get Google tokens
  under that name until it expires (up to 24 hours).
- **Cancel a machine:** take its name out of `worker_identity.machines` and apply gcp. Google
  refuses its certificate for new tokens at once and `cert-signer` refuses to renew it; tokens it
  already holds last up to an hour. Then delete its identity directory. Cancelling the last
  machine leaves the list empty: `cert-signer` keeps running and refuses everyone.
- **The authority's certificate** (once, after the first apply made the KMS key):
  `tools/scripts/worker-identity.sh ca` writes `infra/terraform/live/dev/gcp/worker-ca.pem`
  (public, valid 5 years); commit it and apply gcp, which then makes the pool, `cert-signer` and
  the machines' grants. To replace it: `worker-identity.sh ca --replace`, commit, apply, and enrol
  every machine again.
- **Watching it:** the "heisreal-dev: health" dashboard in Cloud Monitoring ends with two charts:
  certificates issued per machine (four a day each; none for a day means its renewals stopped, so
  its certificate is about to expire; more than four may mean a copy of it is renewing too, so
  cancel and re-enrol it) and renewals refused or failed, by reason.

How it marks jobs: the writer saved the answer, or `/failed` says "give up": taken (acked). The
job doesn't exist any more (404), or the writer refused to count a failure (400): dropped (acked)
and logged. The writer refusing an answer (400) is reported to `/failed` as `answer_rejected`, so
it gives up after 3 like any other failure. The writer unreachable or failing, Google
refusing to sign the worker in, or `/failed` saying "try again": left in the queue, which
redelivers it 10 seconds to 10 minutes later (nacked), three tries at most: the third such
delivery of a job is marked taken instead, with a `retry_limit` ERROR line
(`what: media_job_delivery`), and the job, still open in the table, waits for the 18:00 resend.
Any other copy of that job in the queue over the next 6 hours is marked taken unworked (the
evening's resend, 12 hours after the last send, is tried as usual). The worker counts these in its
memory and in `$XDG_STATE_HOME/heisreal/media-worker/send-backs.json` (job ids and counts only),
so a restart keeps them; delete that file to start every count again. Waiting does not count: a render while another render runs, or
the writer's "not yet" (Bunny hasn't settled a picture, or doesn't agree yet that a video failed;
a failed call to Bunny on a "failed" answer gets the same reply, so the worker can't count it,
but the writer's own count still ends the job at its third). A message that isn't a job it can read is
dropped and logged (that includes one without a video id: every call to the writer names the
job's video).

**When the PC is off:** jobs wait in the queue and the table, and the worker catches up when it
starts. Off for longer than the certificate lifetime (24 hours): the script says the certificate
expired; enrol the machine again (above), then start it. Approving
a story waits for its open check and render jobs and for its transcript (REQ-TRN-015), so stories
with video or audio wait in the moderation queue. Only an Admin's Approve anyway gets past that.

**Is it running?** The worker's last log line, and on Google's side the `media-worker-media-jobs`
subscription's `subscription/num_undelivered_messages` metric in Cloud Monitoring.

Everything is in London (`europe-west2`): the topic stores messages there only, and the writer
runs there. Jobs carry ids only, never a person's name or words. A job is deleted with its file
(erasure, the 7-day tidy-up), and an ended job 30 days after it ended (the nightly
`old-media-jobs` chore).

Until the latest `reviewableFrom` of a story's files has passed (for an uploaded file: the link's
start, 10 minutes, and the format's upload time on /admin/limits; about 10 hours for a video,
2 h 10 min for audio and 4 h 40 min for a picture by default, MA4 D; for a video the worker makes
from a picture: 1 hour after its row was made), or while one of its files' jobs is open, a moderator can't approve it
(`media_recently_uploaded`, with the time it can be; `media_still_processing`). Nor can they while
its video or audio file has no transcript: `transcript_not_ready` while the transcribe job is open,
`transcript_unavailable` once none is coming (it gave up, for example on `no_speech`, or stayed
unanswered after the evening resends). Nothing retries a transcribe job that gave up by itself: the
next check that finds the file ready opens a new one, for example when the person sends the story
again. An Admin can
approve while a job is open, the transcript is missing or the file could still be replaced (Approve
anyway, REQ-MOD-091, REQ-MOD-092); the approval records the skipped wait. The checks of the files
themselves (at Bunny, and the picture checks) still apply.

### Processing is stalled

A story's video stays "not processed yet" (no `processing`) or `processing`.

1. Is Bunny done? `tools/scripts/tf.sh bunny-cli stream videos show <video id> --library <library id>`.
   If it's still encoding, wait.
2. Look at the file's jobs (a developer on dev, or api-user's database login):

   ```sql
   SELECT id, kind, reasons, queuedAt, sentAt, sends, failures, lastError, doneAt, outcome
   FROM mediaJob WHERE file = storyFile:`<video id>` ORDER BY queuedAt;
   ```

   - **No job:** Bunny's notice didn't arrive or was refused. A refused one is a request event in
     api-user's log with `error.type: WebhookRefused` (bad signature: check the secret
     `bunny-stream-readonly-key` has the library's current read-only key, which the bunny root writes):
     `gcloud logging read 'jsonPayload.http.route="/v1/webhooks/bunny" AND jsonPayload.error.type="WebhookRefused"' --project heisreal-dev --limit 20`.
   - **Open, `sentAt` empty:** the send failed. In api-user's log: the webhook's request line
     answers 503 with `error.type: MediaQueueUnavailable` (`error.code` says why: `TimeoutError`
     means Pub/Sub never answered within 10 seconds), or, after a submit or a picture change,
     `Couldn't send a story's media jobs` (`media_job.send_failed`). The resend's failure is
     `media-resend: some deletions failed` (`failedIds`) in the housekeeping Job's log.
     Bunny retries for about 4 hours; the 18:00 resend (below) sends it after that.
   - **Open and sent:** it waits for the worker. The worker is off (the Pi is down, or no developer runs it) or its login
     lapsed, so jobs wait in the queue up to 31 days, and in the table for good; start it
     (above) and it catches up. How many wait: the `subscription/num_undelivered_messages` metric
     of `media-worker-media-jobs` in Cloud Monitoring.
     Each evening at 18:00 London time (when Joel's machine is on) the housekeeping Job's media
     resend sends every job not ended whose last send (or, never sent, its writing) is over 12
     hours old again, adds the reason `resent` and counts the send, for three evenings: until the
     job has been sent 4 times (its first send and three evenings), or its third London calendar
     evening (the first 18:00 over 12 hours after it was written, and the next two) has passed, so a
     failed send still uses up its evening and a clock change neither adds nor takes one. Ages are
     counted to 18:00 that day, so a run that starts late loses no evening; a run started at another time counts as a late run of the last
     18:00. Once its last send is made, or a send fails on its last evening by age, the run logs
     one `retry_limit` ERROR line (`what: media_job_resend`; a manual rerun that evening logs it
     again only if that last send failed); after that it isn't sent again, and 12 hours on the moderators' list shows "a
     problem on our side" until the worker answers it. Starting the worker is usually enough: the queue
     still holds the earlier sends for 31 days. A redelivered
     duplicate is harmless. To resend now: `gcloud run jobs execute housekeeping --region europe-west2 --wait
--update-env-vars HOUSEKEEPING_CHORES=media-resend` ([apps/housekeeping/README.md](../../apps/housekeeping/README.md)).
     Last sent over 31 days ago: no copy is left in the queue and nothing sends it again by
     itself; follow "Send every open job again" below.
   - **Open with failures:** the worker keeps failing; `lastError` says why, and the worker's own
     log says more.
   - **`gave_up`:** `errorType` says why (api-admin reads it): `file_unusable` (Bunny failed the
     file, the person was asked for a new one: nothing to do), or ours, after 3 failures
     (`bunny_unavailable`, `worker_error`, `other`). For ours, the nightly housekeeping
     (`media-retry`) opens a new check of the file of a waiting story, or of a published story the
     site took off itself, on up to 3 nights; the night that opens the third (once it is open) logs one
     `retry_limit` ERROR line (`what: media_nightly_retry`); after that the moderators' list shows
     "a problem on our side", and a story off the site stays off (never deleted automatically,
     Joel 2026-11-14). The jobs of a waiting story or one the site took off aren't tidied away after 30
     days, so the count holds and the retries never start again. `media-retry` also opens a check of
     such a story's file that is still `processing` when its newest job ended in an answer over 4
     hours ago (Bunny's last notice was lost), any number of nights, not counted (REQ-MOD-168). Once the
     3 retries are used, the database refuses every new job of that file, from whatever sends it
     (`fn::media::retries_used`, in `mediaJob_rules`): re-encoding the video at Bunny doesn't
     help, because Bunny's "finished" notice is refused like the rest, and nor does the owner
     sending the same file again. Fix the cause first (so a new check can work), then one of:
     the owner presses Edit and uploads a new file (a new file starts with no give-ups) and sends
     the story again; a Moderator or Admin rejects the story with a note (it is then deleted with
     the other rejected stories); or an Admin deletes it from its review page.
   - **`gone` or `stale`:** the story no longer shows that video (replaced, removed), the video's
     title isn't the story's id, or a newer answer was already in. Nothing to do.

### Send every open job again

The housekeeping run `media-resend-all` sends every media job that hasn't ended to its queue once
(REQ-ERR-044): transcribe jobs to `transcribe-jobs`, every other kind to `media-jobs` (TC9). Nothing starts it but a person or an agent, with the
command below.

**Who may run it (CWA-33).** It is due when the workers take jobs again (step 1) and step 2 finds
open jobs last sent over 31 days ago. Then:

- **Dev, or any environment that is not production:** an agent runs steps 3 to 5 without asking
  anyone.
- **Production:** an agent runs steps 3 to 5 only when a person has asked for this run. Otherwise
  it stops after step 2 and reports the `stranded` and `open` counts to the person it works for.
  Every production run needs its own fresh ask: a repeat (step 3 again after a failure) and a dry
  run too. An earlier ask never covers a later run.

**Why it is needed.** The queue keeps each sent copy of a job for 31 days. The 18:00 resend sends
an open job again for three evenings only. So once the workers (Joel's machine, later the church
machines) have been away for more than about a month, an open job has no copy left anywhere and
nothing sends it again: it stays open for good, and a moderator can't approve its story.

1. **Start the workers first**, and wait until they take new jobs: "Is it running?" in
   "Running the media worker" above. Sending while no worker runs only starts the 31 days again.
2. **Check for jobs with no copy left.** Count the open jobs last sent (or, never sent, written)
   over 31 days ago, through the read-only `backup` login (a database viewer: it changes
   nothing). Run it from the monorepo's root. It needs `gcloud` signed in, Docker, and the dev
   cluster's kubectl context `gke_heisreal-dev_europe-west2_heisreal-dev`, made once by
   `get-credentials` ([infra/terraform/README.md](../../infra/terraform/README.md), "Looking at
   the cluster"); `--context` picks it whatever context is current.

   ```bash
   # The SurrealDB image the cluster runs, as pinned in kustomization.yaml.
   IMG="$(awk '/newName: ghcr.io\/he-is-real\/surrealdb/{n=$2; getline; print n ":" $2}' \
     infra/k8s/surrealdb/base/kustomization.yaml)"
   echo "$IMG"   # ghcr.io/he-is-real/surrealdb:<tag>@sha256:<digest>; empty: wrong folder
   kubectl --context gke_heisreal-dev_europe-west2_heisreal-dev \
     --token="$(gcloud auth application-default print-access-token)" \
     -n database port-forward svc/surrealdb 18001:8000 &
   PF=$!
   BP="$(gcloud secrets versions access latest --secret=surreal-backup-password --project=heisreal-dev)"
   echo "SELECT count() AS stranded FROM mediaJob WHERE doneAt = NONE
     AND (sentAt ?? queuedAt) < time::now() - 31d GROUP ALL;
   SELECT count() AS open FROM mediaJob WHERE doneAt = NONE GROUP ALL;" |
     docker run --rm -i --network host "$IMG" sql --endpoint http://127.0.0.1:18001 \
       --auth-level database --username backup --password "$BP" \
       --namespace heisreal --database main --hide-welcome --json
   kill $PF
   ```

   `stranded` above 0: go on (in production only if a person asked: "Who may run it" above). No
   row (none open) or `stranded` 0: stop; the queue still holds a copy of every open job and the
   worker takes them by itself. Write down `open`. A run changes no job's last-sent time, so a job
   an earlier run sent still counts as `stranded` until the worker ends it: if a run ended in the
   last day or so, read its event (step 4) before deciding to run again.
   Without cluster access, a dry run lists every open job's id instead (step 3 with
   `,HOUSEKEEPING_DRY_RUN=true` added to `--update-env-vars`): its event's `selected` is the
   number open, and it sends nothing.

3. **Run it** (dev; for production, its own project in `--project` once it exists), keeping the
   execution's name in `EXEC` for step 4, then wait until it ends. `resend_all` stops with a
   message and answers 1 instead of waiting forever when the run didn't start or its state can't
   be read:

   ```bash
   resend_all() {
     local p=(--project heisreal-dev --region europe-west2) ended
     EXEC="$(gcloud run jobs execute housekeeping "${p[@]}" \
       --update-env-vars HOUSEKEEPING_CHORES=media-resend-all --format 'value(metadata.name)')" ||
       { echo "Not started: gcloud run jobs execute failed (why is above)." >&2; return 1; }
     [ -n "$EXEC" ] ||
       { echo "Not started: gcloud named no execution." >&2; return 1; }
     echo "Started $EXEC"
     until ended="$(gcloud run jobs executions describe "$EXEC" "${p[@]}" \
       --format 'value(status.completionTime)')" || {
       echo "Can't read $EXEC (why is above). It may still be running: don't start step 3 again." >&2
       return 1
     }; [ -n "$ended" ]; do sleep 30; done
     gcloud run jobs executions describe "$EXEC" "${p[@]}" \
       --format 'value(status.succeededCount.yesno(yes=succeeded,no=failed))'
   }
   resend_all
   ```

   The last line prints `succeeded`, or `failed` (a send failed, an error stopped it, or it ran
   out of time). Either way, step 4 says which. `Not started`: nothing was sent; fix what gcloud
   printed and run step 3 again. `Can't read`: the run started and may still be sending. Don't
   run step 3 again (that sends every open job twice): wait, run the function's two `describe`
   commands by hand until `completionTime` is set, then go on to step 4.

4. **Read its event**, from that execution only (an earlier run's never answers for this one):

   ```bash
   gcloud logging read --project heisreal-dev --freshness 1d --format 'json(jsonPayload)' \
     "resource.labels.job_name=\"housekeeping\" AND labels.\"run.googleapis.com/execution_name\"=\"$EXEC\" AND jsonPayload.event=\"job\" AND jsonPayload.task=\"media-resend-all\""
   ```

   One wide event per run (`event: "job"`, `job.name: media-resend-all`), with its `ref`,
   `job.duration_ms`, the database's timings (`db`) and the sends' (`external.pubsub`).
   - `outcome: "ok"`, `dryRun: false`, `failed: 0` (message
     `media-resend-all: sent N of N open, 0 failed in … ms`): every open job was sent.
     `deleted` is the number sent and equals `selected`, the number open (`open` from step 2,
     give or take jobs that started or ended in between); `ids` lists them (left off past 1,000
     jobs, so the line stays under Google's size limit). `more` is always `false`: it sends them
     all in one run.
   - `outcome: "error"` with `error.code: "some_sends_failed"`: `failedIds` weren't sent, or were
     sent but not recorded (the queue or the database didn't answer; `external.pubsub.status`
     says `error` or `timeout` when it was the queue). Nothing sends them again by itself: run
     step 3 again.
   - `outcome: "error"` with `error.code: "stopped"` (message ends `stopped by an error`):
     nothing more was sent after that error; an `event: "error"` line with the same `ref` holds
     its stack trace. Run step 3 again once the cause is fixed.
   - **No event for that execution: the run did not finish.** Treat it as failed, whatever else
     you see. Read that execution's other lines (the same command without
     `AND jsonPayload.event=… AND jsonPayload.task=…`). `housekeeping refused its settings` with
     `The media-resend-all run needs MEDIA_JOBS_TOPIC and TRANSCRIBE_JOBS_TOPIC` means media ready is off in that
     environment's OpenTofu, so there is no queue to send to. Nothing at all and a failed
     execution: it ran out of time or was cancelled before it wrote its event; some jobs may have
     been sent. Run step 3 again (what a second send does: below).
   - `dryRun: true` without asking for it: that environment's housekeeping is set to change
     nothing (`dry_run` in its OpenTofu settings), so nothing was sent. Sending needs that
     setting changed, which is Joel's decision: report it to him.

5. **Check it worked.** Within minutes the `media-worker-media-jobs` subscription's
   `subscription/num_undelivered_messages` rises by about the number of check and render jobs
   sent, and `media-worker-transcribe-jobs`'s by the number of transcribe jobs (TC9: each kind
   goes to its own topic), then they fall as the workers take them (transcribe jobs only while a
   worker with transcription on runs), and the worker logs one line per job. An hour or so later, run step 2
   again: `open` and `stranded` have both fallen, as the workers end the jobs sent. `stranded`
   counts a job still open whether or not this run sent it (the run changes no job's last-sent
   time), so a job left in it is a stalled job like any other: "Processing is stalled" above.

**What it does:** sends every job that hasn't ended, whatever its age and however often it was
sent, oldest first, in the message api-user sends with the run's trace id in `traceId` (so the
worker's event for each job carries the run's `ref`), and adds the reason `resent` to each job
sent. **What it doesn't:** change a job's last-sent time or its send count (`sentAt`, `sends`;
REQ-ERR-045), so only the run's event shows its sends; open, end or delete a job; touch a job
that has ended (including `gave_up`); start the 3 nightly retries again; write a `retry_limit`
line of its own (only a database conflict that outlasts its three tries writes the shared
`conflicting_save` one); run on a timer.

**What the 18:00 resend and the moderators see afterwards.** Both read each job as if the run had
not happened. A job marked "Can't be reviewed yet: a problem on our side" keeps that mark while
the workers take it, until it ends. A job the 18:00 resend would have sent anyway is sent then
too, even if the run sent it a few hours before: one extra copy, handled like any redelivery
("What a second run does" below). A job that has used its three evenings stays used.

**What a second run does.** It sends every still-open job once more; each copy is
handled like any redelivery:

- A check job: the worker first asks Bunny for the video's current state (one read of Bunny's
  API per copy), then gives the answer to the result writer. A job that no longer exists (its file
  went) answers 404, and the worker drops the copy. On a job that has ended, the outcome stays,
  and a "failed" or "gone" answer counts nothing. Any other answer newer than the file's last is
  written as the file's facts, as a fresh Bunny notice would be: if Bunny's facts changed since
  (it re-encoded the video, or is encoding it again), the story shows the new ones, and a ready
  audio file whose story picture changed opens a render job.
- A render job that has ended answers its outcome when the worker asks for its upload pass, so
  nothing is made again. The worker makes one picture video at a time, so a second copy of an
  open render waits and then finds it ended; a retried render reuses the video already made.
- Copies of one story's jobs go in order (the story is the ordering key).

One case drops a copy unworked: a job whose three tries ran out on the worker is remembered there
until a few minutes before the next 18:00, and any copy of it before then is taken unworked
(`send-backs.json`, "Running the media worker" above). To have such a job worked now, stop the
worker, delete that file, start it, and run step 3 again.

## The AI check's ratings

What the AI check does is in `docs/product/behaviour/ai-check.md`. A story sent for review, a stored
transcript and "Check again" each publish one message on `rating-jobs`, and a test run one for each of
its test stories; Pub/Sub pushes each to `workflow` (`POST /v1/rating-jobs`), which asks OpenRouter and
stores one `storyRating` row.

- **The switch** is `ai_check` in `infra/terraform/live/<env>/gcp/main.tf`: `off`, `test-stories` (the
  private test stories only) or `all`. To stop every call to the AI, set it to `off` and apply:
  nothing more is published, a message already waiting is dropped, and `workflow` loses the key.
  Turning it down lets work already started finish on the old revision: usually within 10 minutes, the
  request's time limit, though Cloud Run may let it run on past that. To stop every call at once,
  disable the key in OpenRouter.
- **What happened to one rating:** look for `job.name = "rating"` in `workflow`'s logs; `job.result`
  says how it ended, and `job.id` is the rating's id.

| `job.result`                                     | Meaning                                                               | What to do                                                            |
| ------------------------------------------------ | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `rated`                                          | Stored                                                                | Nothing                                                               |
| `off`, `gone`, `no_words`, `repeat`              | Nothing to rate now, or already being made                            | Nothing: a recording is asked for again when its transcript is stored |
| `paused`                                         | The month's limit at OpenRouter is spent                              | Wait for next month, or ask the owner to raise it                     |
| `unavailable`                                    | OpenRouter or TypeSafe failed 3 times                                 | Ask again later                                                       |
| `wrong_model`, `bad_answer`                      | Another release answered, or an answer without a number for each area | Nothing was stored but the reason; look at what OpenRouter changed    |
| `model_unknown`, `no_configuration`, `malformed` | Our own mistake                                                       | File a bug                                                            |

- **A message waits at most an hour** in the queue. A rating lost that way, or while `workflow` was
  down, is not made again on its own: ask for it again.

### Check at the first real call

No test calls OpenRouter, so these come from its published schema alone. Before `ai_check` leaves
`off` for good, set it to `test-stories`, rate one test story and check:

- the request is taken as sent: `state` and each question's `instructions` as objects, `provider`
  naming only the zero-retention endpoint;
- each answer is `type: "score"`, and its `score`'s range is the one `rating/questions.ts` turns into
  0 to 100;
- `model` in the answer is the dated release we asked for;
- `usage.cost` and `usage.input_tokens` are there (`rating.cost_usd` in the log);
- a long story isn't marked `truncated`, which is stored as `bad_answer`;
- at the spending limit, the status and the error's `limit_source` are ones `rating/openrouter.ts`
  stores as `paused`;
- a `429` carries `Retry-After`.

## Where uploads land

People's uploads go straight from their browser to Bunny; our services never handle the bytes
(M2). api-user creates each upload and signs a short-lived link for that one item. How it's
signed and what each link enforces: [infra/terraform/README.md](../../infra/terraform/README.md),
"Uploads".

| Upload       | Goes to                                                                  | Stored in                                            |
| ------------ | ------------------------------------------------------------------------ | ---------------------------------------------------- |
| Video, audio | Bunny Stream by TUS (`video.bunnycdn.com/tusupload`), one video per item | Frankfurt, Germany: the library's storage            |
| Story image  | The images storage zone by S3 PUT (`uk-s3.storage.bunnycdn.com`)         | London: `heisreal-dev-image-store` in dev, no copies |

"Story image" is any story's own picture (M2 plan PR 10): a written story's image, an audio
story's picture, or a video's own thumbnail (Joel, 2026-10-30). It's always `story.image`, at
`stories/<story id>/<32 hex>.webp`; cards and the story page show it in
place of Bunny's generated thumbnail (`clipPicture`, `libs/story-cards`). Processing and the
media-ready step can't change it: the story points at the picture's own file row (`image.file`,
the storyFile table), and workflow writes only that row's processing fields
(`libs/database/schema/schema-04-stories.surql`).

**Picture check at submit (Joel, 2026-10-30):** when a person submits a story with a
picture, api-user reads only the first 40 bytes of the file from the images zone (a presigned GET
with a `Range` header). The file must be there, of the exact size recorded at upload, a WebP of
the recorded width and height, and without EXIF, XMP or animation (a canvas never writes them; a
colour profile and transparency are fine: Chrome writes an sRGB profile into every WebP). If not,
submit answers `400 image_not_uploaded` and the person adds the picture again; api-user logs
`Picture <path> refused at submit: <reason>`. If the zone gives no clear answer, submit answers
`503 uploads_unavailable` and the person tries again. A picture that passes is marked
`processing = 'ready'` on api-user's login, which is what approval needs for pictures until M7.

**Largest picture file (Joel, 2026-11-20):** an Admin sets it at /admin/limits, "Media and uploads"
(`submissionSettings.imageMaxBytes`: 3 MiB by default, 200 KiB to 7,080,000 bytes; the same for
everyone). It must fit the time allowed to upload a picture (`imageMaxUploadSeconds`) at 200 bytes
a second: the Limits page and the database refuse a size or time that doesn't (MA4 D).
The presigned PUT binds the exact `Content-Length` declared at RequestUpload, so a file in the zone
is never bigger than what api-user and the database checked then (`400 validation_failed` on
`/fileSizeBytes`; the database's `limit_upload_size`). At submit, after the picture check above
(which matches the zone's size to the recorded one), api-user checks that size against the
setting in force now: over it, submit answers `400 image_not_uploaded` with "Your picture is
larger than we can take now…" and logs `Picture <path> refused at submit: over the limit (<size> >
<limit> bytes)`. The media worker accepts pictures up to 7,080,000 bytes, the most the limit can be.

**Size check at submit (REQ-SHR-201):** when a person sends a video or audio story, api-user asks
Bunny for the size of the file it holds (`GET /library/<library id>/videos/<video id>/storage`, field
`data.originals`, in bytes) and refuses one over the person's limit (`409 media_over_limit`). An audio
story whose file is already its picture video is judged by the size the media check saved for its
recording (`realSizeBytes`, on the picture video's row or its recording's). If none was saved, api-user
asks Bunny the recording's; once Bunny or our database no longer has the recording, it answers `409
media_failed` and the person uploads it again (REQ-SHR-203). Bunny has the
size as soon as the file has arrived, before processing it, and answers in about 0.04 to 0.25 s.

- When several are asked at once, Bunny answers some with an empty `429` and no `Retry-After`; a
  second or two later it answers. api-user asks up to three times, with waits of 1 and 2 seconds, 7.5
  seconds at most in all.
- No size after that: `503 uploads_unavailable`, the story stays a draft, and api-user logs
  `retry_limit` with `retry.what` `file_size_at_bunny`. If every send fails this way, check that the
  library still keeps originals (`original_files_keep`, below), then Bunny's status.
- `SizeCheckUnavailable` on the request's event: Bunny refused the call. Check the library key.

**MP4 copies (Joel 2026-11-06):** the library also makes an MP4 file of each video and audio
item per encoded resolution (`<video id>/play_<height>p.mp4`, up to 1080p; stored with the video in
Frankfurt), so "Download my data" can give the person their video as a file: a 7-day signed link
to the largest copy (`mp4Url`). api-user asks Bunny's API which copies each video has
(`hasMP4Fallback`, `availableResolutions`), one call per video, because the database doesn't
record it. Videos encoded before the switch have none (`mp4Url` is `null`).

**Kept originals (Joel 2026-11-17):** the library keeps each video's original upload
(`original_files_keep = true`), as the browser sent it, for later social media processing. The size
check at submit (above) reads its size, so it must stay on; "Download my data" still gives the MP4 copy. It is stored with the video
(Frankfurt) and is deleted with it: every deletion (erasure, a replaced or removed upload,
housekeeping's tidy-up) calls Bunny's delete-video API, which removes the whole video, original
included. Videos uploaded before the switch have no original. Early play stays off, since it
would serve the original to viewers.

Bunny's MP4 copies can carry the upload's location: on dev (2026-11-06) the 360p copy of a tagged
MOV kept it as a `loci` box, while the 480p and 720p copies, the HLS playlists and segments, the
thumbnail and the preview kept nothing. So the browser removes it before upload (M2, Joel
2026-11-06; `apps/web/src/lib/strip-media-metadata.ts`): in an MP4, MOV or M4A file, every `udta`,
`meta` and XMP `uuid` box (top level, `moov`, `trak`, `mdia`, `minf`) becomes a `free` box of the
same size, zeroed. No offsets move and the media isn't re-encoded. MP3, WAV and WebM files, and
files whose boxes don't add up, upload as they are.

Opening a link from the file sends no `Referer`, so the library allows requests without
one; the signed token still guards every file. Anyone allowed to watch a published video can also
fetch its MP4 with the player's token: it is the same video they can already watch.

No personal data goes into Bunny names: a video's title is the story id and an image's path
is under the story's folder. Deleting an image leaves its folder behind, so deletions remove
the folder too. To check uploads still work against dev: `pnpm nx run dev-seed:upload-spike` (a
developer, with gcloud ADC and ffmpeg; it deletes what it uploads).

## Replaced and orphaned videos

Each video or audio story has one Bunny video at a time, titled with the story id. api-user
creates it when the person chooses a file (RequestUpload), and the database puts it on the draft
through its file row (`storyFile`; the person's browser never names a video).

- **Replaced:** choosing another file creates a new video and deletes the old one at Bunny at
  once, because nobody reviewed it. Its file row is marked detached (`detachedAt`); the nightly
  sweep deletes the file again once no upload link for it can be used (11 hours, `fn::upload::links_expire_after`;
  a 404 counts as done), then the row, with its transcript and captions. A delete that failed keeps the row, so
  the next night tries again. The same goes for a replaced or removed picture. A row still there
  a day or two after `detachedAt` means the clean-up is failing:
  `SELECT id, detachedAt FROM storyFile WHERE detachedAt < time::now() - 2d`.
- **Deleted stories:** when a person deletes a story, in any state,
  api-user deletes every video it made for that story (its file rows) at Bunny straight
  after the database commits, and the story's picture folder too (Joel 2026-11-14; the
  folder also stays queued for housekeeping's final pass). Only those videos and that folder:
  dev's seeded media and site assets are never touched. The file rows go with the story, transcripts and captions included (TC19); the
  upload limits count from `uploadLog`. An
  Admin's Delete on the review page does the same from api-admin (Joel 2026-11-14). Both
  use the same code (`discardDeletedStoryMedia`, `@heisreal/story-cards/story-media`): the
  deletions run side by side and the Delete waits at most 8 seconds for them. A failure there, or
  one Bunny hadn't answered in time (`… Bunny hadn’t answered within 8 s`), is logged
  (`Couldn’t delete the deleted story’s video …`, `Couldn’t delete stories/<id>/ …`) and left to
  the sweep and the queue.
- **Orphans** (a video on Bunny that no story shows) happen when that delete fails (api-user
  logs `Couldn’t delete replaced video …` or `… a deleted story’s video …`), when the database refused the file row after the video
  was created and the delete after it failed (`… after a refused upload`), when api-user lost the
  database's answer to the file row and couldn't tell whether it committed (`… has no known outcome;
video kept`: never deleted then, since it may be the draft's file; the person's retry with the
  same Idempotency-Key settles it), or when a person
  abandons a draft whose file never finished (Bunny keeps it at status 0, "created").
- **The nightly sweep** (the `housekeeping` Cloud Run Job, `apps/housekeeping`; set up in
  [infra/terraform/README.md](../../infra/terraform/README.md), "Housekeeping") deletes them at
  03:30 London time. A video goes only if all of these hold:
  - it's a story video: its title is a story id, and it's in no collection. So site videos (the
    `site-assets` collection) and dev-seed's clips (titled `dev-seed/clip-NN-r<revision>`) are never touched;
  - Bunny made it more than 48 hours ago. An upload in progress, a draft that has just been given
    it, and a file row with no known outcome (settled by the person's retry within the
    Idempotency-Key's 24 hours) are left alone;
  - no story points at it, and no file row made or renewed (a resume signed its link again) in
    the last 48 hours names it.

  It deletes at most 50 videos a night (`max_deletions`), oldest first; the rest wait for the
  next night. With `dry_run` on it only logs what it would delete; dev runs with it off
  (Joel, 2026-11-07; [apps/housekeeping/README.md](../../apps/housekeeping/README.md)).
  Its log is one JSON line per chore with counts and ids only:
  `gcloud logging read 'resource.labels.job_name="housekeeping"' --limit 20`.

- **Abandoned drafts**: the same Job first deletes drafts nobody has touched for 186 days
  (6 months of 31 days, `fn::story::draft_retention`), the way a person deletes their own
  draft. Resuming an upload counts as touching the draft: api-user signs the link only once that
  is recorded, and the two can't both win a race. Their videos are then orphans, and go in the same run once they're 48 hours old.
- To look for orphans by hand: a story id with no story, or a video id that isn't the story's
  `record::id(mediaFile)`:

  ```bash
  tools/scripts/tf.sh bunny-cli stream videos list --library <library id> --output json | jq '.[] | {guid, title, status, dateUploaded}'
  ```

  Delete one with `tools/scripts/tf.sh bunny-cli stream videos delete <guid> --library <library id>`.
  A Stream video has no storage folder to remove (the empty-folder issue is the images zone's).

- **A link still in use after submit:** a TUS link lasts until the file row's `reviewableFrom`
  (up to 10 hours), and a moderator's approval waits for that (an Admin may approve anyway).
  api-user signs no new link once the story is submitted.
- **An unfinished upload dropped:** Bunny drops an unfinished upload once the link it began with
  ends; a newer link carries it on only before then (tested at Bunny, 29 December 2026). It also
  drops one after about 48 hours without activity. The upload page starts the file again from the
  beginning after the first link's end, and says so.

## Replaced and orphaned images

Pictures (M2 plan PR 10) work like videos, but api-user **never deletes a replaced or removed
one itself**: the nightly sweep does, once its PUT link can no longer be used (the
`detached-files` chore: the file `stories/<story id>/<32 hex>.webp`, then its
row). A deleted story's pictures go a whole folder (`stories/<story id>/`) at a time, through the
deletion queue (`pendingDeletion`, kind `image`). **Every story delete queues its folder**,
whoever deletes it, in the same transaction (the database event `story_picture_folder`, one row
per folder): it works from the story itself, never from its file rows, because a
replaced picture's row goes once its file is deleted (a queue built from those rows missed files).

- **Erasure**: api-user deletes the erased person's stories' folders straight after
  the commit, and the nightly housekeeping retries what failed.
- **A person deleting their own story** (Joel 2026-11-14) and **an Admin's Delete**:
  the service deletes the folder at once, straight after the commit (see "Deleted stories"
  above); its row stays queued for the final pass below and as the backup if Bunny failed then.
- **Abandoned drafts** housekeeping deletes: the next night's pending-deletions chore
  deletes the folder (the dry-run rule applies: in a dry run it only logs it).
- **Late uploads:** an upload link signed just before the story's delete could still be used after
  it was deleted (a picture's for 10 minutes, the longest link for 10 hours). So a folder's row
  stays queued after a delete until its **final pass**, 10 hours 5 minutes after the story went
  (`finalPassAt`); the database refuses to remove the row before then, and the first delete at
  or after it (housekeeping's next run, or api-user's after a later erasure) removes the row.
  A failed try still waits and counts as usual; dry runs and the per-run limit apply.
- **Reused story ids:** while a folder's row is queued, the database refuses
  to create a story with that id, except for a system user (dev-seed's reset reuses its ids). A
  second delete of the same id moves the final pass to 10 hours 5 minutes after it and makes the row due
  again, so a recreated story's late upload is still caught.

A story that never had a picture costs one delete answering 404. dev-seed's reset queues one per
seeded story, then takes off the queue those of the stories with a picture, which it has just put
back (`apps/dev-seed/README.md`, "The stories' pictures").

Deleting a folder deletes everything in it (Bunny's Edge Storage API,
`DELETE https://uk.storage.bunnycdn.com/<zone>/stories/<story id>/` with the zone password as
`AccessKey`; 200, or 404 once gone), so the picture and any it replaced go together. Housekeeping
reads the zone password through the bunny root's `storage_password_readers`; without it, picture
deletions wait in the queue and the run logs an error.

A picture its story stopped pointing at is deleted by the nightly `detached-files` chore:

- **Replaced:** a new picture for the same story (the old one's upload still counts
  towards the hourly limit; pictures never count towards the weekly one, Joel 2026-10-30).
- **Removed:** the person removes the picture (`PATCH` `image: null`), or a video's thumbnail
  (the video goes back to Bunny's own).

Otherwise each of these leaves an orphan file in the images zone:

- **Never uploaded:** the file row committed and the picture is on the draft, but the browser's PUT
  never arrived (closed tab, expired 10-minute link). The story then points at a missing file;
  processing (M7) marks it `failed`, and approval waits for `ready`. A picture whose PUT
  arrived after the person replaced it is an orphan too.
- **Lost answers:** api-user lost the database's answer to the file row; the retry with the same
  Idempotency-Key replays the same path, so nothing new is made. The browser keeps the upload's
  request until its PUT succeeds (or answers 412: the file is there), so a PUT that failed or
  whose answer was lost is retried at the same path with a freshly signed link, never a new row.

Find orphans by listing a story's folder and comparing with the story's `record::id(image.file)`, then delete the file and, if it's empty, the folder (the Edge Storage API,
`DELETE https://uk.storage.bunnycdn.com/<zone>/stories/<story id>/`; deleting a folder's last
object by S3 leaves the folder behind).

## The Stream player

Videos and audio play in Bunny's player, a frame from `player.mediadelivery.net`. Its look comes
from the Stream library's settings in OpenTofu (`bunnynet_stream_library.media` in
`infra/terraform/modules/bunny/main.tf`), matched to the site theme (`libs/web-ui/src/styles/theme.css`).
Change them there, never in Bunny's dashboard: a dashboard change shows up as drift in the next plan.

| Setting                                                          | Value                  | Why                                                                                                                                                                              |
| ---------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `player_version`                                                 | 2                      | Bunny's current player. `player-head.html` targets its element names.                                                                                                            |
| `player_primary_color`                                           | `#4e9ba0`              | The brand teal: the progress bar, volume level and large play button. Bunny's default is orange.                                                                                 |
| `player_font_family`                                             | `inter`                | The time, menus and captions. The site's DM Sans isn't one of Bunny's eight fonts; Inter is the closest. Bunny serves it from fonts.bunny.net.                                   |
| `player_captions_font_color`, `player_captions_background_color` | `#ffffff` on `#000000` | Captions sit on the picture, not on the page, so they don't follow the site theme. White on opaque black is readable on any frame.                                               |
| `player_captions_font_size`                                      | 20                     | Bunny's default size.                                                                                                                                                            |
| `player_language`                                                | `en`                   | The player's own labels.                                                                                                                                                         |
| `player_controls`                                                | Bunny's set            | Bunny's defaults without AirPlay (no Apple-specific technology). Bunny draws them in its own order.                                                                              |
| `player_watchtime_heatmap_enabled`                               | off                    | No viewing data on the progress bar (no public engagement signals).                                                                                                              |
| `watermark_*`                                                    | 0                      | No watermark.                                                                                                                                                                    |
| `vast_tag_url`                                                   | empty                  | No adverts.                                                                                                                                                                      |
| `player_custom_head` (`player-head.html`)                        | CSS                    | 44 px touch targets (apps/web/AGENTS.md), an opaque black background, the site's teal focus ring, and a dark icon on the teal large play button (5.9:1; white on teal is 3.2:1). |

Rules for `player-head.html`, checked by the module's tftest: CSS only, with no script, imports or
external URLs. It relies on the player's element names, so a Bunny player update could undo it;
`apps/dev-seed/behavioural/media.behaviour.ts` measures the real player's controls on a 320 px phone
and on a desktop card. The player's closed settings menu takes part in its layout, and captions add a
row to it, so the head stops the control bars shrinking: without that, a player shorter than about
210 px pushes its buttons out of the frame.

The player is dark in both site themes, like the design's player. It can't follow the site's
light/dark switch: it's a frame from another domain, and Bunny's embed has no theme setting or URL
parameter. No autoplay: web asks for `autoplay=false` on story pages, and a card's player starts
only from the visitor's press (`apps/web/src/components/stories/story-media.tsx`).

Not in the OpenTofu provider, so left at Bunny's values (checked 2026-10-25): playback speeds,
compact controls (off), remember position (off: the player stores nothing until a visitor changes
a setting, `/privacy`), and the video metadata exposure.
