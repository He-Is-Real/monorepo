# dev-seed

Resets the **dev** database to the dummy dataset, or to a private one ("The private dataset" below). A Cloud Run Job, dev only, defined in
`infra/terraform/modules/gcp/dev_seed.tf`. Started by the "Reset dev data" Action or by a
developer. It never runs anywhere else: OpenTofu refuses it outside `heisreal-dev`, the program
refuses unless its settings say dev, and the reset itself refuses unless the database says dev.

## What it does

First it makes sure dev's two staff test accounts exist in Clerk (`src/app/staff.ts`, "Signing in as
staff" below). Then it puts the dummy stories'
pictures in place, and checks them again at the end ("The stories' pictures" below). In between, one transaction, all or nothing (`src/app/seed.ts`):

1. Checks `_setting:current`: environment `dev` (and that the terms of use and the testimony
   consent exist, which the migration seeds everywhere).
2. Wipes the content: `story` (and with it its `storyStatusLog` and `storyFile` rows), `idempotencyKey`,
   every theme and category but Other, and fixture people (`user:seed_*`) no longer in the dataset.
3. Loads the dataset (`src/app/dataset`; the numbers here are the dummy one's): 8 fixture people with made-up Clerk ids (`fixture_<id>`, so nobody can sign in as them), the theme
   categories (Topics, Journeys, Feelings) and their themes, and 29 stories. Each story is created as a draft and walked to its final state the way
   the services will (send, decide), one status log entry per step, so versions, dates, feedback and
   decisions look real.
4. Agrees every fixture person to the latest terms of use and testimony consent (plan 4e): the
   pointers on their user row, which a system user may set. A pointer only moves when it isn't on
   the latest version, so a reset keeps when they agreed, and a newly saved version is agreed at
   the next reset. No fixture story has the optional social media sharing consent, so no dummy
   story may be shared beyond the dev site.
5. Puts the two staff test accounts on the staff list, and takes off any older test address.

Kept: people who signed in with Clerk (and their agreements), the legal texts' versions,
settings and the migration ledger.

It signs in as `dev_seed`, a dev-only system user (EDITOR) that SurrealDB's startup init creates
when the cluster root's `dev_seed_login` is on. Table permissions don't apply to it, but every
event does: story types and shapes, text limits, the status log's steps and the
approval gate. `integration/seed.int-spec.ts` loads the dataset into a real SurrealDB with
the real schema on every PR.

## The dataset

`src/app/dataset/index.ts`. 13 video, 3 audio and 13 written stories; 17 approved, 6 waiting for
review, 2 sent back with feedback, 1 rejected, 1 taken down by its author to edit, 2 drafts. Edge cases: anonymous
byline, a 140-character title, 1 and 5 themes, a theme only one story has, a highlighted theme
with no story, non-Latin text, a long text on an audio story, video and audio stories with and without text, written text at
exactly 200 and 10,000 characters, a short draft, a picture that is pixel art, and a waiting video with stored captions and a clip
of its own (`seed_v13`) and a waiting story with a picture (`seed_w13`), which the behavioural tests
approve and take down. `seed_w02` also waits with a picture, for a person to approve by hand. A
waiting story that can't be approved says so in its title, as does one whose video was never uploaded,
because the player shows the video host's 404. `dataset.spec.ts` keeps the dataset covering every
story type and moderation state as it grows. Every published video and audio story has a transcript and captions, which say what its clip
says ("Speech and transcripts" below). The walking skeleton's old slug, `test-story-walking-skeleton`, stays published.

## The private dataset

Realistic made-up stories that dev can show in place of the dummy ones (REQ-DEVS-007).

**Nothing from it may be copied into this repository**: not into tests, fixtures, docs, logs, commits,
issues or pull-request text. This repository and its CI logs are public. Tests of this code use the
nonsense set in `testing/nonsense.ts`.

**Where it is.** The files live in the private `project` repository at
`context/research/ai-moderation/private-seed/`. The folder holds:

- `dataset.json`: a `Dataset` (`src/app/dataset/types.ts`) as JSON, with clip and image ids of its own
  (lowercase letters, digits and hyphens). Copy `testAccounts` and `newcomerAccounts` from
  `src/app/dataset/index.ts`, so dev's test accounts keep working.
- `<clip>.mp4` (video) or `<clip>.m4a` (audio) for each clip a story uses. The ending says which it is.
  A clip may be minutes long.
- `<image>.webp` for each image.
- `bunny-media.json`: what Bunny holds, written by the upload. Commit it there, beside the rest.

**Upload it** after any change, signed in with your gcloud ADC (needs ffprobe). Use an absolute path, since
a relative one starts at this repository's root:

```bash
pnpm nx run dev-seed:upload-private --dir /path/to/private-seed --dry-run
pnpm nx run dev-seed:upload-private --dir /path/to/private-seed
```

It checks the whole folder first, then puts what is missing at Bunny as `dev-seed-private/<id>` and both
JSON files in the bucket `heisreal-dev-seed-private`. Running it again uploads no media. To change a clip
or picture, give it a new id, because a file already at Bunny is never replaced; then delete the old one
at Bunny. `--library-id <id>` is needed only for a library other than the one in `bunny-media.json` here.

**Apply it:** Actions → "Reset dev data" → Run workflow (main) with `dataset: private`, or:

```bash
gcloud run jobs execute dev-seed --project heisreal-dev --region europe-west2 --wait --update-env-vars DEV_SEED_DATASET=private
```

**Go back:** the same with `repo`, which is also what a run without a choice loads. Every deploy to dev ends with
a reset to `repo`, so apply `private` again after one. The behavioural tests need `repo`.

The Job checks the files as it does the dummy dataset and refuses a set with a problem (exit 2) before it
changes anything. Its log names story ids, fields and rules, never a story's words: keep new errors that way.

## Media (uploaded once)

| What                                                                                                    | Where                                      |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| The spec: 8 video clips, 3 audio clips (at most 20 s), 5 WebP images with fake GPS EXIF, 1 of pixel art | `src/app/media.ts`, `src/app/pixel-art.ts` |
| What each clip says, as transcript and captions                                                         | `src/app/speech.json`                      |
| The generated files (not committed)                                                                     | `tmp/dev-seed-media/`                      |
| What Bunny holds: video ids, encode results, image paths (committed, no keys)                           | `src/app/bunny-media.json`                 |

The files aren't committed: about 4 MB of binaries in a public repo for something uploaded once.
The spec regenerates equivalent files any time, and the seed only needs what Bunny reports.

A developer uploads them once, from their own machine (needs Podman, ffmpeg with libx264, libwebp,
libmp3lame and drawtext, and access to the dev `bunny-*` secrets):

```bash
pnpm nx run dev-seed:generate-media
pnpm nx run dev-seed:transcribe-media           # only when a clip's words or voice changed
tools/scripts/tf.sh bunny output bunny          # note stream_library_id
pnpm nx run dev-seed:upload-media --args="--library-id <id> --dry-run"
pnpm nx run dev-seed:upload-media --args="--library-id <id>"
git add apps/dev-seed/src/app/bunny-media.json apps/dev-seed/src/app/speech.json  # commit in a PR
```

**To change a clip**, also change `CLIPS_REVISION` in `src/app/media.ts`: it is part of the clips'
titles, so the new ones go up beside the old, which the deployed site plays until the new record is
live. Delete the old videos at Bunny after that deploy; nothing else does. Never change a clip or its
thumbnail at Bunny by hand: the thumbnail gets a new file name, and the story's picture then answers
404 (this happened to `clip-07`).

For a new library (a new Bunny account or a recreated library), first empty the record, since
`upload-media` refuses a record for another library:
`{ "libraryId": "", "clips": {}, "images": {} }`.

**Uploaded** to the dev library (789855) and storage zone (`heisreal-dev-image-store`): the 8 video
and 3 audio clips on 2026-12-16 (revision `r2`, the first with speech), images 1 to 5 on 2026-10-25
and image 6 on 2026-12-16. All encoded with the spec's sizes and lengths. Bunny Stream accepts audio-only
MP3s: it encodes them as a blank 1280x720 video at 360p, 480p and 720p (about 1 MB each), so
`bunny-media.json` keeps their length; their width and height are their thumbnail's (below).

**Audio clips use the site's default audio thumbnail** (since 2026-10-24), not Bunny's speaker
poster: `upload-media` sets `media/default-audio-thumbnail.jpg` on each audio clip that still has
Bunny's `thumbnail.jpg` (Stream API "Set Thumbnail"; Bunny stores it as `thumbnail_<hash>.jpg`)
and records that `thumbnailPath` with the picture's size (1280x720, `DEFAULT_AUDIO_THUMBNAIL`):
an audio story's width and height are its thumbnail's (Joel, 2026-10-24). A new thumbnail is changed media for a story already approved
(it needs approving again), so run "Reset dev data" after committing the new `bunny-media.json`: the stories are
seeded again with it. The image's source is `media/default-audio-thumbnail.svg`; render it with
`magick -density 96 default-audio-thumbnail.svg -quality 82 -sampling-factor 4:2:0 -strip
default-audio-thumbnail.jpg` (1280x720, about 26 KB). The waveform stays inside rows 260-460, so
it survives the player's cover crop into a wide audio bar.

### The stories' pictures

`upload-media` puts each picture at `dev-seed/<id>.webp`, once. No story shows it from there: every
reset copies it to `stories/<story id>/<32 hex>.webp` (`src/app/pictures.ts`), the path a real upload
gets, so approving a dummy story runs the same checks. Two stories may use one picture.

The copy is made again on every reset because deleting a story deletes its folder at Bunny: an
Admin's Delete at once, the nightly housekeeping after any other delete. The reset deletes every
story too, so it takes the folders it has just filled off housekeeping's queue. The originals are in
no story's folder, so nothing deletes them. If Bunny can't be reached for this
first copy, the reset fails before the database changes.

A folder can be deleted while the reset runs: the nightly housekeeping or an Admin's Delete took it from
the queue before the reset did. So after the database commits, the reset checks every picture and
copies a missing one again. If that fails, the Job fails and says the database was reset but a picture
may be missing: reset again.

One gap is left. A delete that reaches Bunny after that check still removes the picture, the reset
reports success and nothing is queued to put it back. An Admin's Delete can do this for seconds; a nightly run
(03:30) that read its list before the reset can do it until it finishes the list. Approving
that story then fails, or its picture doesn't load: reset again.

### Speech and transcripts

Each clip speaks the words in `src/app/media.ts`. They are obviously test words, spoken by espeak-ng
(free software; its voices are made by rules, so they are nobody's) in a throwaway container, a
moment in and then silence to the clip's length. `transcribe-media` runs the media worker's own
recogniser and transcript rules on each finished file and writes `speech.json`, so the times are
real. It fails unless the recogniser heard exactly the clip's words: change the sentence or the voice
until it does. `clip-06` and `clip-10` are long enough for a second paragraph (REQ-TRN-005).
`clip-06`, the story with non-Latin text, speaks English: the recogniser knows Greek but could not
understand espeak-ng's, and knows no Korean, Japanese or Arabic.

A story that isn't published keeps its transcript and captions in the database only. The reset doesn't
send captions to Bunny, so `upload-media` also puts the published stories' captions there (REQ-TRN-022). When
staff take one of those stories down on dev, its captions go; after the next reset they are missing
until the nightly run puts them back, with an error line for each.

### Pixel art

`image-06` is our own 40 x 30 drawing, enlarged 25 times with hard edges as the share page enlarges a
small picture before its upload (REQ-SHR-068), and stored lossless.

### What an upload run does

`upload-media` finds each clip by its title (`dev-seed/<id>-<revision>`) and each image by its path
(`dev-seed/<id>.webp`) and uploads only what's missing, so a second run uploads nothing. It waits
for Bunny's encode and refuses a size or length that doesn't match the spec. Until
`bunny-media.json` lists every clip and image the dataset uses, the Job refuses to run (exit 2).

## Running it

| Task                     | Command                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------- |
| Reset dev                | Actions → "Reset dev data" → Run workflow (main)                                       |
| Reset and test dev       | Actions → "Dev behavioural tests" → Run workflow (main)                                |
| Reset to private stories | "The private dataset" above                                                            |
| Reset dev by hand        | `gcloud run jobs execute dev-seed --region europe-west2 --project heisreal-dev --wait` |
| Behavioural tests only   | `pnpm nx run dev-seed:behavioural` (after a reset; your gcloud ADC)                    |
| Developer tests (dev)    | `pnpm nx run dev-seed:upload-spike` (your gcloud ADC and ffmpeg; `*.developer.ts`)     |
| Full caption test (dev)  | "The full caption test" below                                                          |
| Unit / integration tests | `pnpm nx test dev-seed`, `pnpm nx run dev-seed:test-integration` (Docker)              |
| Dataset in other tests   | `@heisreal/dev-seed/testing`: `devDatabaseWithDataset()` (test-only; a devDependency)  |

Exit status: 0 done, 1 failed, 2 refused. After a 1 the log says which part failed: the
database reset is one transaction, all or nothing, but Clerk's test accounts and some pictures may
already be done.

The behavioural tests (`behavioural/`) check the API (`api.behaviour.ts`), the pages
(`web.behaviour.ts`) and media token auth (`media.behaviour.ts`): a published video's player,
thumbnail and HLS, an audio player and a written story's image are signed and load; the same links
unsigned or with a moved expiry get 403 from Bunny, and so do the images of unpublished stories
(`seed_w02`, `seed_w05`); the story page's player plays (it fetches the HLS playlist); and on a
320 px phone and a desktop card the real player's controls are at least 44 × 44 px and fit inside it (the web e2e
stub can't prove this; the CSS is the library's custom head, `modules/bunny/player-head.html`). `moderation.behaviour.ts` acts as staff (below): the Moderator
approves `seed_v13` and takes it down, and its captions must be at Bunny only in between (it prints how
long each took), and approves `seed_w13` and takes it down; an Admin opens an Admin-only page and the Moderator is refused it. The media
checks need signing on in dev (`api_public_read_media`, `infra/terraform/README.md`, "Media token
auth").

Every browser test here takes `test` from `@heisreal/policy-watch` (lint enforces it), as the
website's e2e tests do: a test fails when a page, a frame (Clerk's, Stripe's and Bunny's too) or a
worker reports that the page policy refused, or would refuse, a load. The policy has no report
address, so this is where a refusal is caught (HDR-4). The failure lists each refusal's directive,
address and page.

## Signing in as staff

Dev has two staff test accounts, a Moderator and an Admin (REQ-DEVS-006). A test signs in with
`signInAsStaff(page, 'Moderator')` from `behavioural/staff-session.ts`; nobody clicks anything.

**Their addresses are secret.** Anyone who knows one can sign in to dev as staff, because Clerk's
development instance accepts one public code for every `+clerk_test` address, and this repository's
CI logs are public. So:

- The addresses are only in Secret Manager (`test-moderator-email`, `test-admin-email`), made by
  OpenTofu (`infra/terraform/modules/gcp/test_staff.tf`). CI's test job and a developer's own
  gcloud ADC read them.
- The helper never types an address into the page. Don't assert on or print a page or answer that
  shows one: the Staff page and, for staff, a story's history do.
- Put a new test that signs in as staff in `STAFF_TESTS` (`behavioural/playwright.config.ts`): that
  project records no trace, screenshot or video.
- To change both: bump `test_staff_rotation`, apply, then run "Reset dev data".

## The full caption test

It shares a new spoken video on dev, waits for a worker to transcribe it, approves it and takes it
down as the Admin, and checks that the captions are at Bunny only in between. Nobody clicks
anything.

```bash
pnpm nx run dev-seed:upload-spike --output-style=stream story-transcript
```

It prints each step and each timing as it happens.

- **When:** recommended after a change to the media worker, the recogniser, the transcription job,
  the captions or the Raspberry Pi's system image. It is the developer's judgement, never required
  for a merge, and nothing runs it on a schedule. Every deploy already runs the quick check of
  captions on a story that has them (`moderation.behaviour.ts`).
- **How long:** under half an hour, mostly the transcript. A Moderator can't approve a video until
  its upload link has ended (about 10 hours, REQ-MOD-088), so the Admin test account approves it
  with Approve anyway (REQ-MOD-092).
- **Needs:** a worker with transcription on (the Raspberry Pi), your gcloud ADC, `gh` signed in, the
  dev cluster's kubectl context, Podman, and ffmpeg with libx264.
- **Not during a deploy:** every deploy to dev ends with a reset, which deletes every story, the
  test's too. The test won't start while a deploy or a reset is under way, and if one comes
  while it runs it fails saying so. Run it again when no deploy is under way, and hold merges until
  it is done.
- **At most twice an hour:** it uses "Download my data", which allows two an hour.
