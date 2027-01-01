# Database permissions

Who may read and write what in SurrealDB, the engine quirks that shape the schema, and what
command handlers must do about them. The schema (`libs/database/schema`) is the source of truth
and its comments give the field-level detail; this page is the map. The reasoning behind the rules
is in the decision docs in `../project/context/research` (`m0-schema-consent-decisions.html`,
`privacy-consent-architecture.html` section 4e, `db-review-2-decisions.html`); git history has the
review rounds that led here.

Runs on **SurrealDB v3.2.4** (the digest the cluster runs) with **surrealdb.js 2.2.2**.
Notes that name 2.0.8 were measured on that version.

## Files and tests

| Path                                      | What                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `libs/database/schema/schema-0N-*.surql`  | Declarative schema, one file per area, applied in name order as one step                                                     |
| `libs/database/schema/access-clerk.surql` | `DEFINE ACCESS clerk`, only when `$clerk_jwt_public_key` is set                                                              |
| `libs/database/schema/data/000N-*.surql`  | Run-once data scripts (0001 settings, 0002 legal texts v0, 0003 theme Other, 0004 sharing principles and Get ready texts v0) |
| `libs/database/schema/migrate.py`         | The migration runner: the migrate Job and the tests both use it                                                              |
| `libs/database/integration/*.int-spec.ts` | Integration tests against a real SurrealDB                                                                                   |

```bash
pnpm nx run database:test-integration    # needs Docker
```

- The schema sits under an Nx project so a schema change makes it "affected" and runs
  `test-integration` in CI.
- Vitest's global setup runs `docker run` with the image from
  `infra/k8s/surrealdb/base/kustomization.yaml` (tag + digest), on RocksDB, the production engine.
  `SURREAL_TEST_URL` / `SURREAL_TEST_USER` / `SURREAL_TEST_PASS` use a running server instead.
- Each spec file gets its own namespace. An OWNER `migrator` applies the bundle with `migrate.py`;
  each service gets a `service` record with a random argon2-hashed password; Clerk is an RS256 key
  pair generated per run, passed as `clerk_jwt_public_key`.
- Every **denied write** test asserts the empty result **and** checks, through the migrator, that
  the row is unchanged or absent.

## Who connects

- **System users** (`$auth = NONE` in rules): the `migrator` (OWNER, schema and data scripts), the
  backup (VIEWER), and in dev only `dev_seed` (EDITOR, created only when OpenTofu sets
  `dev_seed_login`; its reset refuses unless `_setting:current` says dev). They bypass
  permissions, but every event still runs. Many fields let a system user supply a value (times,
  `actor`, `updatedAt`) so data loads and tests can age rows.
- **Services** sign in with record access `svc` as a `service` record: `service:api_public_read`
  (read-only), `api_user`, `api_admin`, `workflow`, `housekeeping`. Passwords come from Secret
  Manager; SurrealDB's startup init writes the hashes (`infra/k8s/surrealdb/base/init.surql.tmpl`).
- **People** open a session with their Clerk token (`DEFINE ACCESS clerk`, `sub` → `user` by
  `clerkUserId`; see "Clerk side"). A person's commands run in their own session, so the
  database checks ownership. Moderators and admins act through api-admin's login, which names them
  (`by`, `changedBy`, `publishedBy`).
- Only the migrator can `DEFINE`/`REMOVE` anything; every service and person session is refused,
  and the guard events and functions survive the attempts (`schema`).

## Rules by table

"Live" below means `fn::person::live`: the person exists and isn't erased, and the write bumps
their fence (see "Transactions").

### People (`schema-02-people.surql`)

- **`user`.** A person reads their own row; api-user, api-admin and workflow read all. Only
  api-user's login creates one (on first use, `provisionPerson`). Updates: api-user and api-admin
  (erasure), and the person's own session for their agreement pointers only (`user_agreements`).
  Housekeeping (RQ-58) reads, and erases with
  `fn::account::erase`, only a row that never agreed to any terms of use (`termsOfUse` NONE), isn't
  erased and was created over 30 days ago (`fn::account::never_agreed_due`); a row that agreed to
  an older version never is, nor one of dev's test accounts (`fn::account::dev_test_account`: dev-seed's `submitterLimits.devSeed` mark, refused outside dev). Its update rule leaves out the status (the engine also checks the
  row after the write), so `user_never_agreed_erasure` refuses any housekeeping write but the
  erasure of a row due before it. `createdAt` is the server's, except from a system user.
  Nobody deletes. Every person has a `clerkUserId` from creation until erasure
  (`user_clerk_required`); only api-user may change it, once, id → `NONE` at erasure, and
  housekeeping the same way for a due row (`user_clerk_binding`, `user_erasure_final`, on create
  too). `status` is `active` or `deleted`: erasure sets it, and it never goes back. Every "is this
  person erased?" rule asks `status = 'deleted'`. Specs: `person-session`, `erasure`,
  `never-agreed`, `service-permissions`, housekeeping's suite.
- **`favourite`** (hearts, private): id `favourite:<ulid>`, made within 5 s of now
  (`fn::favourite::made_now`, so none is backdated); one per person and story. Only the person
  reads, creates and deletes their own; nobody updates; no service login reads them, nor does the
  story's owner. A new heart needs a live person, fences the story's owner too, needs the latest
  terms of use and a story published now (`favourite_rules`). A story that stops being public
  keeps its hearts; lists read only public stories, so it drops out. Erasure deletes the person's
  hearts (`user_erasure_favourites`) and a story's delete takes its hearts. Not built: the owner's
  count per story. A person can't count others' rows, so it will be a counter the
  `favourite_rules` event keeps in its own table (never on the story, so hearts don't bump its
  `version`), readable by the owner only: a number, never who. Specs: `favourites`, api-user's
  `favourites`.
- **`erasedIdentity`** (the deletion safety net's tombstone): id = sha256 of the Clerk user id, nothing else. Only
  api-user's login reads it; api-user's creates it, and housekeeping's only for the Clerk id of a
  row due for its erasure (`fn::account::never_agreed_fingerprint`); nobody updates or deletes it. `user_not_erased_identity`
  refuses that Clerk id on any `user` create or update. It is a retained identity fingerprint
  (pseudonymous personal data, not anonymous), kept so a deleted sign-in can't come back; the
  privacy policy must say so.
- **`pendingDeletion`**: what must still go outside the database: `bunny_video`, `image` (a
  deleted story's folder `stories/<story id>/`) and `clerk_user`. No person link. api-user creates
  rows (never `image`), and housekeeping only a `clerk_user` row naming a row due for its erasure
  (`fn::account::never_agreed_clerk_id`); a story's delete queues its folder (`story_picture_folder`, keyed
  `pendingDeletion:⟨image-<story id>⟩`, from the story row, whoever deletes it). api-user and
  housekeeping read, update `attempts`/`nextAttemptAt` (`fn::erasure::retry_after`: 1 h, doubling,
  at most a week) and delete rows. A folder row can't be deleted before its `finalPassAt` (10 h 5 min
  after the delete, `fn::erasure::final_pass_after`: the longest upload link,
  `fn::upload::longest_link`, and 5 minutes), because a link signed just before the delete may
  still be used until it ends. A story can't be created while its folder row is still
  queued, so an old row never deletes a new story's pictures. A system user may: dev-seed's reset
  recreates its stories, takes the folders of those with a picture off the queue and copies again any
  picture that is gone; a delete already under way can still remove one after that, until the next
  reset (`apps/dev-seed/README.md`, "The stories' pictures"). Specs:
  `erasure`, `images`, housekeeping's `housekeeping`.
- **`staffMember`** (the Staff page's list): id = the
  email, lower-case (`staffMember:⟨ann@heisreal.today⟩`); `email` (the same, `@heisreal.today` only),
  `role` (`Moderator` or `Admin`), `addedBy` (the adding Admin's email from their token; NONE = the
  deploy's baseline step; set once), `addedAt`. Only api-admin's login reads, creates, updates and
  deletes (it checks the caller is a Moderator or an Admin to read, and an Admin to change); no other
  service sees it. Roles live in Clerk: no
  authorization reads this table. Removing or demoting the last `Admin` row is refused
  (`staffMember_last_admin`, `staff:last_admin`), and each such change bumps `fence:staff-admins`,
  so of two overlapping removals of the last two Admins the second conflicts. System users are
  exempt (wiping dev data). Staff work emails, not story data: not linked to `user`, not on the
  erasure checklist. Specs: `staff`, api-admin's `staff`.

- **`blockedEmail`, `blockedIp`** (the block list, Joel 2026-11-11): id = the value,
  lower-case (`blockedEmail:⟨spam@example.com⟩`; `blockedIp:⟨203.0.113.7⟩`, IPv6 in its short
  form as api-admin writes it, `canonicalIp` in `libs/http`); `email` / `ip` (the same; a valid
  email, `string::is_email`, or IP address, `string::is_ip`), `addedBy` (the adding Admin's email
  from their token; required from any session, NONE only from a system user), `addedAt`, `note`
  (optional, why it is blocked: trimmed, 1–500 characters, or NONE, Joel 2026-11-22).
  api-admin's login reads, creates, deletes and updates (it checks the caller is an Admin); an update
  can change only `note` (the value, `addedBy` and `addedAt` are read-only; no record of who
  edited it). `note` has its own field permission: only api-admin reads or writes it. **api-user may read one row it names:** the rule is `email = $blockCheck` /
  `ip = $blockCheck`, the query's own parameter, so api-user can ask whether one email or address
  is blocked (at a person's first call and when a story is sent) but can't list the block list, and
  never sees a note.
  No other service or person reads either table. Not linked to `user`, kept after erasure on
  purpose (a block is permanent until an Admin removes it). Specs: `block-list`, api-admin's
  `block-list`, api-user's `account` and `stories`.

### Stories (`schema-04-stories.surql`)

- **`story`: one table, its content only.** `currentStatus` points at its newest status
  entry that moved it (none = a draft, never sent); `image: {file}` and `mediaFile` point at its `storyFile` rows (a picture has no description:
  Joel, 2026-11-14).
  - **Read:** the owner; api-admin, workflow, housekeeping all rows (api-admin's read already
    covers the moderators' list, Joel 2026-11-14, so it needed no new database
    permission: the database knows moderators only as api-admin's login, so api-admin itself
    keeps drafts never sent, `currentStatus` NONE, to Admin sessions, on the list and on a story's
    review answer); everyone else (the public,
    api-user's login, other people) only stories whose current entry is `approved`, and only the
    published fields. Private fields (`submitter`, the sharing consent and its date, `createdAt`)
    are the owner's and those services' only; api-user reads `submitter` only once the owner is
    erased (erasure's delete needs it). Housekeeping never reads the words (`slug`, `title`,
    `body`, `bylineName`).
  - **Create:** the person's own draft, live, after agreeing to the latest terms of use,
    testimony consent and sharing principles (`story_agreements`). `version` and `createdAt` are the server's.
  - **Write scope, dropped silently outside it:** content fields only by the person, and
    only while `editing` (`story_owner_content_lock`); never api-admin or
    workflow. File pointers only through a new `storyFile` row (`storyFile_attach`, api-user's
    login), except that the person may take their picture off, and
    that workflow may move `mediaFile` from an audio file to that file's own picture video
    (`mediaFile` permissions: only to a row whose `renderOf` is the current file, never off;
    `story_files` refuses anything else as `media_not_granted`). That move keeps the story's
    `version` (`$renderMove`, set by the result writer only; Joel 2026-11-07,
    audio-picture-video.html 1B).
  - **Media jobs from the story (event `story_media_jobs`, elevated):** a video or audio story
    entering `pending` from `editing` writes a check of its file (reason
    `submitted`); an editable audio story whose picture changes, with the same file, writes a
    `render` job (reason `picture_changed`). api-user sends them after the person's write.
    `currentStatus` only through the status log's event. `submitter` is `READONLY` (an error).
    `updatedAt` is the server's time except for system users.
  - **Shape (`fn::story::shape_problem`, event `story_shape`):** `written` needs non-blank
    text and no video or audio, may have a picture; `video`/`audio` hold exactly one file of their
    format from submit on, and may also have a picture (an audio story's picture, a video's own
    thumbnail). Pixel sizes positive, never beyond 1:3 or 3:1
    (`fn::shape::allowed`). Specs: `story-shape`.
  - **Limits (`story_limits`, `story_text_limits`).** On the person's own writes
    only: no new draft over the open-drafts limit (`limit_open_drafts:`); no first submission before
    `fn::story::next_submission_at` (`limit_weekly_submission:`). Whoever writes (system users and
    the migrator included): text over `storyTextMax` refused
    only when it gets longer (`story_text_too_long:`); at submit the text length and
    `themesMin`–`themesMax` themes, every one still existing (`story_text_too_short`,
    `story_theme_count:`, `story_themes_changed:`). No grandfathering (Joel, 2026-10-30): every
    later action meets the limits in force. A story already submitted is never re-checked. Hard
    ceilings: 50,000 characters, 20 themes. Limits are anti-spam controls, not invariants: a write
    in flight when a setting changes may finish under the old values. Specs: `submission-limits`,
    `themes`, api-user's `stories`.
  - **Approval (`story_approval_media`; `story_approval_testimony`):** refused unless every
    file is `ready` with its sizes and length (`fn::story::approval_problem`; `media_not_ready:`,
    api-admin `409`) and the submitter has a testimony consent (any version). Specs:
    `media-processing`, `agreements`.
  - **A moderator's approval waits for the media (Joel 2026-11-07;
    `storyStatusLog_step`, `fn::story::approval_wait`):** a moderator's approved entry (from
    pending or rejected, or "show again" from hidden) is refused while an upload link for the story's video,
    audio file or picture could still be used (until the latest `reviewableFrom` of its files, see
    `storyFile`; `media_recently_uploaded:`, with the time it can be approved) or a check or render job for those files is open
    (`media_still_processing:`), or its video or audio file has no transcript
    (`fn::story::transcript_wait`, TC21: `transcript_not_ready:` while its transcribe job may still be
    answered, else `transcript_unavailable:`; both from `fn::story::transcript_state`, which the
    moderators' list reads too). An
    Admin may approve anyway, the upload cooldown included (MA4 D, 2026-12-29): api-admin sets
    `skippedMediaWait` (roles live in Clerk), which the database accepts only on a moderator's
    approval that the wait would refuse, and the entry records it. The system's
    hide and show again, and system users, are never held. Specs: `approval-wait`.
  - **Delete:** erasure (api-user, api-admin; api-admin's is also an Admin's Delete on the review
    page, Joel 2026-11-14: the role check is api-admin's, as for every moderator action);
    the owner, live, in any state (Joel
    2026-11-11; drafts too); housekeeping only for `fn::story::deletion_due(id)`, past
    `fn::story::deletes_at`: a draft (never sent) untouched for 186 days
    (`fn::story::draft_retention`) since the later of `updatedAt` and its files' `renewedAt`; a
    story in editing after it was sent, untouched by the same clock for the settings'
    `editingRetentionDays`; a rejected story the settings' `rejectedRetentionDays` after its status
    entry's `at` (Joel 2026-11-11), only while it is still rejected (overturned:
    its clock stops, by its new state). The owner's page shows the same `fn::story::deletes_at`
    (api-user's `deletesAt`). A delete takes the status log, AI ratings and
    others' hearts (`story_erasure_cascade`) and the search row (`story_search`), and queues the
    picture folder; its `storyFile` rows go with it (TC19), each with its `mediaJob` rows, and the
    upload limits count from `uploadLog`. Specs: `story-deletion`, `person-session`, api-user's `my-stories`, housekeeping's suite.
  - `themeIds` (text copies of `themeRefs`, computed) exists for the element index (gotchas).
- **`storyStatusLog`: one entry per step, append-only (Story states, Joel 2026-11-11).**
  Fields: `story`, `action` (what happened: `sent`, `editStarted`, `changesRequested`,
  `fileUnusable` (Part 1a), `approved`, `rejected`, `hiddenBySystem`, `shownBySystem`,
  `hiddenByModerator`, `shownByModerator`, `returnedToQueue`, and the history-only
  `fileReplaced`, `pictureReplaced` and `wordsChanged`), `status` (computed from the action: `editing`, `pending`,
  `approved`, `hidden`, `rejected`; a history-only entry keeps the story's), `actor` (set by the database: `person`, `moderator`, `system`), `by` (the person or
  moderator; api-admin alone reads it), `storyVersion`, `comment`, `at` (server time),
  `publishedAt` (approved entries: the first approval's time, kept on later ones), `hiddenReason`
  (`media_unavailable`, `media_changed`), `unusableFile` (the system's `fileUnusable` entries
  only, required there: `recording` or `picture`, which file couldn't be used; Joel
  2026-11-14; owner and api-admin read it), `unusableReason` (the same entries only, required
  there: `unreadable`, `too_big` or `too_long`, why it couldn't be used; TL1, RM1, Joel 2026-12-29; written only by
  the database, read by the owner and api-admin),
  `reviewedMediaFile`/`reviewedImageFile` (approved
  entries: the files approved), `skippedMediaWait` (an Admin's approval during the media wait;
  api-admin alone reads it), `senderIp` (block list: the IP address a person's own
  `sent` entry was sent from, as api-user supplies it, lower-case; dropped on any other entry;
  api-admin reads it and shows it to Admins only; the owner reads it too, for their own "Download
  my data" export), `senderEmail` (Joel 2026-11-17: the email a person's own `sent`
  entry was sent with, the sign-in's verified email as api-user supplies it, lower-case, a valid
  email of at most 254 characters; dropped on any other entry; `READONLY` and never cleared, so it
  goes only with the entry, i.e. with the story or the account; api-admin reads it and shows it to
  Admins only; the owner reads it for their own export), `staffEmail` (on a moderator's
  entry, the Moderator's or Admin's verified email, as api-admin supplies it; required on every
  entry api-admin writes (`storyStatusLog_step`), dropped on any other entry, same email checks,
  `READONLY`; api-admin alone reads it, like `by`).
  - **Read:** the owner (never `by` or `staffEmail`; `senderIp` and `senderEmail` only on their own stories' entries) and
    api-admin; housekeeping every entry that isn't pending for its `story`, `status` and `at`
    only, never who, what was said, the action, the files or `publishedAt` (to find the
    stories due for deletion; a pending story never is), and a pending (`sent`) entry only while
    it still holds a `senderIp` 30 days old (`fn::story::sender_ips_expire_before`), never the
    address (block list: a field it may not read is NONE in its WHERE, so these rows are how it
    picks what to clear), and `hiddenReason` (Joel 2026-11-14: set only on the system's
    own hides, to find the stories the site took off itself whose media check gave up; so for
    housekeeping a story's current entry it can't read is pending, `fn::story::waiting`);
    everyone else only an entry's `story`, `status` and `publishedAt`, while it is its story's
    current approved entry.
  - **Create:** the owner, live, only `sent` and `editStarted`; api-admin only a moderator's
    actions. System and history-only entries come only from the database's own events (elevated),
    never from a direct write. `storyStatusLog_step` checks who may take which
    step (`fn::story::step_allowed`): the owner sends (from editing) and starts editing (Edit, from
    pending, approved or hidden); a moderator (api-admin, naming `by`) approves, sends back or
    rejects from pending (so of two decisions the first wins); from rejected approves, sends
    back or puts it back in the waiting list (`returnedToQueue` → pending, no note; Joel
    2026-11-20); hides (from approved, with a note); and from hidden, whoever hid it, shows again,
    sends back or rejects (Joel 2026-11-20); each naming the staff member's
    email (`staffEmail`). Nothing else: a rejected story is never hidden, shown again or rejected
    again. An approval from rejected runs every approval check (the media wait, the testimony
    consent) and keeps the story's first `publishedAt`. The system hides and shows again for media
    (`hiddenBySystem` needs a `hiddenReason`) and sends a story back when its video or audio file
    can't be used (`fileUnusable`, from pending, approved or hidden: `fn::story::check_files`, in
    the same write as the file becomes `failed`; Part 1a), or, from pending only, when the
    length or real size the result writer records is over the owner's limit (`fn::media::over_limit`,
    which also makes the file `failed` and keeps it so; TL1, RM1; both over: `too_big`). The same finding makes a rejected story's file `failed` and
    leaves the story rejected. A `returnedToQueue` entry of a story whose file is `failed` is followed
    by a `fileUnusable` one in the same write (`storyStatusLog_step`): `too_long` when the file still
    has its length, `too_big` when it has only its real size (`fn::media::found_over_limit`), else
    `unreadable`. A `fileUnusable` entry's `actor`
    is always `system`. Sending back and rejecting need a note.
    History-only entries (`storyFile_attach`'s new file or picture, actor `system`, and
    `story_words_changed`'s once-per-round changed words, actor `person`, while editing a story
    sent before) never
    move the pointer; every other entry moves `story.currentStatus` in the same write, so the
    story's own events (shape, limits, agreements, approval gate) check the step too. No delete
    while its story exists. **The one update:** housekeeping clears `senderIp` 30 days after the
    entry (table `FOR update` for housekeeping on such entries only; `storyStatusLog_append_only`
    refuses any update that changes anything else or doesn't clear it, system users included;
    the other fields are `READONLY`, and `senderIp`'s `VALUE` keeps a value only from a person's
    own `sent` entry or a system user, so housekeeping can only clear it). Specs:
    `person-session`, `write-scope`, `public-view`, `block-list`, housekeeping's suite.
  - `fn::story::status_of($s)` (`currentStatus.status ?? 'editing'`) is the status every rule and
    event asks. App code uses `STORY_STATUS`, `IS_DRAFT` and `isPublished` from `libs/database`
    (`story-status.ts`), never the convention itself.
- **Hiding for media (Joel, 2026-10-23; `fn::story::check_files`).** Whenever a story's file row or
  pointer changes: an approved story whose files have a problem gets a system `hidden` entry
  (`media_unavailable`), or one whose pointers aren't the reviewed files (`media_changed`). A
  story the system hid comes back (a system `approved` entry, first `publishedAt` kept) only while
  it points at both reviewed files, they are ready, and the person still has testimony consent.
  The owner sees a hidden story as published (api-user's `OWNER_STATUS_FIELDS`). Runbook:
  [runbooks/media.md](runbooks/media.md). Specs: `media-processing`.
- **`storyFile`: one row per uploaded file.** Id = the Bunny video id or the picture's path
  (`stories/<story id>/<32 hex>.webp`, `fn::media::own_image`; dev-seed's stories too. The database
  also lets a system user add `dev-seed/<name>.webp`, which no story uses now).
  - **Read:** the person their own; api-user, api-admin, workflow, housekeeping all, except as
    below; everyone else the id, `format`, `width`, `height`, `lengthSeconds`, `thumbnailPath` and
    `transcript` (TC3), of a file an approved story points at now.
  - **`transcript` read (RR17):** its own select rule. The person, api-admin, workflow and
    housekeeping always; everyone else, api-user's login included, only a file an approved story
    points at now (the table's public rule). api-user reads a person's transcript in their own
    session (their own story, "Download my data"). A write by api-user's login (`fn::upload::renew`) leaves the transcript as it was.
  - **`captions` (TC13, TC16, RR17):** `{ language, vtt }`, one WebVTT file in one lower-case ISO 639
    language (`fn::captions::valid`). Its own select rule: api-admin, workflow and housekeeping
    only, never api-user's login, the person or the public read, even while the story is published.
    Only workflow writes it, with the transcript (the transcribe answer); nobody creates a row
    with it. Specs: libs/database's `transcripts` and `story-field-visibility`.
  - **`realSizeBytes` (RM1, Joel 2026-12-29):** the real size of the person's own upload, a whole number
    above 0. Only workflow writes it, in the write that saves a media check's answer: Bunny's own
    figure for a person's upload, its recording's for a picture video (`renderOf`), so it outlives the
    recording's row. `fn::media::over_limit` judges it. Its own select rule, like `sizeBytes`: the
    person and the four services, never the public. api-user reads it at submit. Specs: workflow's
    `real-size`, `write-scope`, api-user's `uploads`.
  - **`reviewableFrom` (MA4 D):** when a moderator may first approve a story showing the file: the
    end of its last upload link for a video or audio file. Only the database sets it, from its own
    clock (`storyFile_link`): on create and on each renewal (`renewedAt`), the link's start plus
    `fn::upload::start_window()` (10 minutes) plus the format's upload time from the settings
    (`fn::upload::max_time`); for a picture video (`renderOf`), its `at` plus the worker's pass
    (`fn::upload::worker_pass()`, 1 hour). It never moves earlier, so a shorter setting doesn't
    shorten a wait already running. Nobody writes it (a write is dropped). Its own select rule: the
    person and the four services. `fn::upload::link_ends` gives api-user the end to sign each link
    with: `reviewableFrom` for a video or audio file, the start plus 10 minutes for a picture.
    Specs: `approval-wait`, api-user's `uploads`.
  - **Create:** api-user's login; and workflow, only a picture video (`renderOf` set; event
    `storyFile_render`: of an audio file of the same story and person, itself `audio`), which
    `storyFile_attach` doesn't handle and which doesn't count towards any upload limit. For
    api-user's rows, `storyFile_attach` (elevated) checks the story is the
    person's, editable, at `storyVersion` (`story_cmd:stale_version`), of that format
    (`upload_refused:`), the upload limits (`limit_upload_size|duration|hourly|weekly:`; a picture
    doesn't count towards the weekly limit) and, for a picture, that the story still shows
    `expectedImage` (`image_changed:`). It then points the draft at the file; a new video also
    takes the story's picture off in the same write (thumbnail crop, Joel 2026-11-22), so
    `story_files` detaches the old picture's row as for a removed one. `story_files` refuses
    a pointer to a row of another story, another kind or detached (`media_not_granted`) for every
    login, system users included (two stories sharing a row would have it hidden, detached and
    deleted through one while the other still shows it), and marks the replaced row `detachedAt`.
    Dev-seed gives each story its own rows; its stories that never go public use a placeholder row
    with a made-up Bunny-style id (`00000000-0000-0000-0000-…`) and nothing at Bunny.
  - **Picture videos and pictures shown by Bunny (Joel 2026-11-06/07):** `renderOf` (read-only:
    the audio file a picture video was made from) and `thumbnailOf` (the picture Bunny shows for
    this video, or that this picture video was made with; only ever a picture of the same story,
    `storyFile_render`). Both are private (not in the public read). Only workflow writes them.
    `fn::story::approval_problem` refuses a story whose file's `thumbnailOf` isn't its picture now,
    or whose video has no `thumbnailPath` of its own (`media_not_ready`).
  - **`thumbnailPath` (TL2):** only workflow writes it: `<bunny video id>/<file name>`, as Bunny named
    it. `storyFile_update` refuses workflow's `ready` for the video of a sent story (any state but
    `editing`) unless the same write leaves `thumbnailOf` as the story's picture now (or NONE) and
    `thumbnailPath` a value `fn::media::own_thumbnail` accepts (`picture_not_shown:`). The writer,
    whose login can't read a waiting story's status, learns from this refusal that the picture is
    needed. api-admin's approval compares the path with Bunny's current file name (no database write).
  - **Update:** workflow the processing fields (`width`, `height`, `lengthSeconds`, `realSizeBytes`,
    `thumbnailPath`, `thumbnailOf`, `processing`) and `checkedAt` (when the newest answer applied reached the result
    writer; it applies only later ones, in the same transaction, Joel 2026-11-07; read like `processing`); api-user `renewedAt` (server time, through `fn::upload::renew`,
    which refuses unless the story still exists, is the person's, is editable and shows that file:
    `nothing_to_resume:`); api-user a picture's `processing`, only as the picture check at submit
    (Joel 2026-10-30): only to `ready`, only on a picture not marked yet, and only the one a
    draft (or story sent back for changes) shows now (`storyFile_update`, `picture_check:`);
    events `detachedAt`. Housekeeping updates none.
  - **`transcript` (TC1, TC3, TC5):** the file's paragraphs, `[{ startMs, text }]` (item fields
    defined so 3.2.4 keeps and types them). Nobody sets it on create; only workflow updates it (the
    transcribe job's answer), and the item fields carry the same rule, so anyone else's nested
    write to one paragraph is dropped. `fn::transcript::valid` refuses anything but 1
    to 2,532 paragraphs of exactly `startMs` (int, 0 or more, strictly increasing) and `text` (1 to
    10,000 characters, one line), at most 200,000 characters in all, for every login, system users
    included. `storyFile_transcribe` (elevated) opens a `transcribe` job when workflow's applied
    check finds the file a waiting story uses ready and it has no transcript (TC4);
    `storyFile_transcript_search` puts a published story's search row in step when the transcript
    of its file changes (TC8).
  - **Processing shows in the story's version.** When a file the story points at changes in
    a field its owner's story shows (`fn::story::file_view`: `format`, `thumbnailPath`, `width`,
    `height`, `lengthSeconds`, `processing`), `storyFile_update` steps the story's `version` in the
    same write (once: not again if that write hid it or showed it again), so the owner's `ETag`
    and `If-Match` see processing. Not for api-user's picture check: the owner's story never shows
    a picture's `processing`, and the submit that follows stays at the person's `If-Match`.
  - **Delete:** with its story, whoever deletes it (`story_erasure_cascade`, TC19); api-user
    (erasure); housekeeping only a row detached for `fn::upload::links_expire_after()` (11 h: the longest
    link and an hour), so
    never one a story shows. It deletes the file at Bunny or in the images zone first (a 404 counts
    as done, so a placeholder's made-up id is fine) and keeps the row when that fails; a picture
    outside the stories' folders (dev-seed's originals, which every reset copies) is never
    deleted, only its row. Specs: `story-deletion`, `uploads`, `images`, api-user's `uploads`, housekeeping's suite.
- **`storySearch`** (search option A, Joel 2026-11-06): one row per published story (`story`,
  `searchText`: title, body and its themes' current names; and what public
  lists filter and sort on, Joel 2026-11-06: `primaryFormat`, `themeIds`, `publishedAt` of the
  current approved entry), full-text index `storySearch_fts`. Search filters, scores, sorts and
  pages inside it, then builds cards for one page. Everyone reads a row only while its story's
  current entry is `approved`; only events write it (`story_search`, `storySearch_theme_renamed`,
  via `fn::story::sync_search`). Writing a row's words bumps `fence:theme-<id>` for each of its
  themes, as a theme rename or delete does, so a row built from a snapshot can't commit alongside
  a rename or delete of one of its themes. Its own table because BM25 counts every indexed row:
  drafts in the index moved published stories' scores. Specs: `story-search`.
- **`mediaJob`** (media ready; Joel 2026-11-07, `media-worker-final.html` section 3): every
  media job, written before it is queued: `file` (the storyFile), `kind` (`check`, `render`,
  `transcribe`: never counted as "a problem on our side"),
  `reasons` (`bunny_finished`, `bunny_failed`, `bunny_deleted`, `bunny_uploaded`, `submitted`, `picture_changed`,
  `resent`, `rendered`), `queuedAt`, `sentAt`, `sends`, `failures`, `lastError` (a short code),
  `madeFile` (a render job's new Bunny video, made before its row; housekeeping never deletes it
  while the job is open), `doneAt` and `outcome` (`applied`, `stale`, `gone`, `gave_up`; set once,
  together), `errorType` (Part 1a, Joel 2026-11-10, P1a-4 A: why it gave up, set with `gave_up`
  and only then, once: `file_unusable`, `bunny_unavailable`, `worker_error`, `other`; only workflow
  writes it, only api-admin reads it). No person's session or the public reads a job; api-admin
  reads them for the moderators' list's "a problem on our side" (`fn::media::our_problem`).
  **Create:** api-user and
  workflow, and housekeeping only a `check` with the reason `resent` (the nightly retry of a
  waiting story's file after our own give-up, Part 1a, or after a lost notice, REQ-MOD-168), through `fn::media::queue_job`, which adds a reason to the file's open job of that
  kind instead (the `mediaJob_rules` event refuses a second open one). The same event (elevated,
  since workflow and api-user can't read a waiting story's status) takes a new job away at once
  when its file's story is waiting for review or off the site because the site took it off, and
  the file has used its 3 nightly retries (Part 1a, `fn::media::retries_used`);
  `queue_job` then answers NONE, whoever called it. A new upload for a file with a transcript
  (api-user, `fn::media::new_upload`, REQ-TRN-027) creates its `transcribe` job with the reason
  `bunny_uploaded`: the same event then ends the file's open transcribe job as `stale` and takes
  the file's transcript and captions off, in that write (api-user itself may write neither).
  **Update:** api-user (new
  reasons, `sentAt`, `sends`), housekeeping (the 18:00 resend: `sentAt`, `sends`, the reason
  `resent`; the hand-run resend, REQ-ERR-044 and REQ-ERR-045: only the reason `resent`, never `sentAt` or `sends`), workflow (all of it); only workflow writes
  `failures`, `lastError`, `madeFile`, `doneAt`, `outcome` and `errorType`. **Delete:** housekeeping, a job 30
  days after it ended, but never while its file's story is waiting for review (Joel
  2026-11-14) or off the site because the site took it off itself (2026-11-14), so its
  give-ups keep counting and its 3 nightly retries never start again; `fn::media::job_kept`. A file's row going deletes its
  jobs (`storyFile_jobs`). Every write
  needs the file's person live and bumps their fence, which also serialises two writes racing to
  open the same job. The result writer saves an answer and ends its job in one transaction.
  An open job holds a moderator's approval of its story (above).
  Specs: `media-jobs` (here, workflow's and housekeeping's), `person-linked`, api-user's
  `media-webhook`, `approval-wait`.
- **Public lists read the status log's `(status, publishedAt)` index** (scale test; query only).
  Browse newest/oldest, by theme or format: the current approved entries (`PUBLISHED_ENTRY`) in
  publish order, filtered by the story's format and theme, until a page is full (3.2.4 stops the
  index scan at the `LIMIT`), then that page's cards. The cursor is a range on `publishedAt`; the
  page's last instant is read whole, so ties sort by story id across pages. Related stories: one
  `story_theme_ids` scan (`themeIds CONTAINSANY`) counts shared themes; the newest of the level
  that fills the sidebar come from the status log index. Local timing:
  `pnpm nx run api-public-read:scale-test`.

### Themes (`schema-03-themes.surql`; themes plan v3)

- `themeCategory {name}`, `theme {name, category, highlighted}`, `themeCatalog:current {version,
changedBy, changedByRole}`. Everyone reads them; only api-admin's login writes them (naming the
  admin on `themeCatalog`); nobody deletes `themeCatalog`. api-admin tidies names and checks
  duplicates, not the database.
- `themeCategory:other` can't be renamed or deleted, by anyone; deleting another category moves its
  themes to Other, not highlighted (`themeCategory_delete`).
- `theme_delete` takes the theme off every story (no consent needed, passes the content lock); a
  story left under `themesMin` is checked only at its next submit. A theme delete and a story
  write adding that theme bump `fence:theme-<id>`, so they can't both commit. Specs: `themes`,
  api-admin's `themes`.

### Legal texts and agreements (`schema-05-legal-texts.surql`; plan 4e)

- `termsOfUseAgreement`, `testimonyConsent`, `socialMediaSharingConsent`, `privacyNotice`,
  `sharingPrinciples`, `preparationGuidelines`, `guidingQuestions` (the last three are not legal
  texts; nobody agrees to the last two and nothing points to them): id = the
  version number from 0, `content` (Markdown), `release_date` (the database's), `publishedBy` (the
  admin; api-admin and system users read it). Everyone reads them, the public included. Only
  api-admin's login creates them, only the next number (`legal_version_number`), and with
  `publishedBy` (`legal_published_by`; system users may omit it). Nobody changes or deletes one,
  the migrator included (`<table>_kept`): a mistake is fixed with a new version. Data 0002 and 0004
  seed version 0.
- **Pointers** `user.termsOfUse`, `user.testimonyConsent`, `user.sharingPrinciples` (SP1),
  `story.socialMediaSharingConsent`, each with its `…AgreedAt` (the database's time). `fn::legal::check_pointer`: only the person's own
  session moves one (`agreement_not_own`), only to the latest version
  (`agreement_version_changed`), never cleared (`agreement_kept`) except by erasure or deleting the
  story. System users load data as given.
- **Agree first:** creating, editing or submitting a story and an upload made for the person need
  the latest terms of use, testimony consent and sharing principles (`terms_agreement_required`,
  `testimony_consent_required`, `sharing_principles_required`); a heart needs the latest terms. Withdrawing, deleting and erasure
  need nothing. Specs: `agreements`.

### Settings and limits (`schema-06-settings-and-logs.surql`)

- **`submissionSettings:current`**: everyone reads; only api-admin's login writes (with
  `changedBy`, `changedByRole`); nobody deletes; min ≤ max checked (`submissionSettings_check`).
  It also holds housekeeping's two deletion times, `rejectedRetentionDays` and
  `editingRetentionDays` (7 to 3,650 days).
  `fn::settings::submission()` reads the limits; `fn::settings::upload_ceilings()` caps uploads
  (10 GiB video, 2 GiB audio, 3 h), which is also what trusted people get.
  `imageMaxBytes` (200 KiB to 7,080,000 bytes, 3 MiB by default; Joel 2026-11-20, MA4 D) is the
  largest picture file for everyone, trusted too: `fn::upload::image_limits()` reads it for
  `storyFile_attach`. The longest upload of each format, `imageMaxUploadSeconds` (16,200 by
  default), `audioMaxUploadSeconds` (7,200) and `videoMaxUploadSeconds` (35,400), are 600 to
  35,400 seconds each (MA4 D); `submissionSettings_check` refuses an `imageMaxBytes` that couldn't
  be uploaded in `imageMaxUploadSeconds` at 200 bytes a second (`image_upload_too_short:`).
- **`submitterLimits:<user id>`**: `trusted` and optional overrides. The person reads their
  own; api-user and api-admin read; only api-admin writes (naming the admin; a reset is an update,
  so it says who); only api-user deletes (erasure). `devSeed` rows are refused outside dev.
  `fn::limits::effective($user, $uploaderIsAdmin)` is the one definition of what applies. An Admin
  has no hourly or weekly upload limit. The database holds no roles, so api-user passes
  `$uploaderIsAdmin` from the verified sign-in: with an upload, as a query parameter, which
  `storyFile_attach` hands on. When it reads the limits it leaves those two out for an Admin itself.
  The parameter counts only from api-user's login and only when exactly `true`;
  otherwise the limits apply, so a person's session can't lift its own.
- **`submissionLog`**: one row per first submission, written and pruned to 7 days by
  `story_limits` only, no story link (deleting a story doesn't free the week). The person reads
  their own; api-user deletes at erasure; housekeeping reads and deletes only entries over 7 days
  old.
- **`uploadLog`** (TC19): `person`, `at`, `format`: one row per upload a person starts, written and
  pruned to 7 days by `storyFile_attach` only, in the file row's transaction. No link to the story
  or file, so replacing a file or deleting a story frees no upload limit;
  `fn::upload::next_allowed_at` counts from it. A picture video (`renderOf`) writes none. Read and
  deleted as `submissionLog`. Specs: `story-deletion`, `uploads`, housekeeping's suite.
- **`idempotencyKey`**: id `[service, user record | 'svix' | 'stripe', key]`. api-user and api-admin
  read and write all; a person creates and reads only `['api-user', $auth, …]` (live), never updates
  or deletes, so the command, key and stored response commit in one transaction (`runIdempotent`).
  Housekeeping reads and deletes only expired keys. Specs: `person-session`, the `idempotency`
  unit spec, housekeeping's suite.

### The AI check (`schema-07-ai-check.surql`)

Only api-admin and workflow read these tables. No person's session, api-user, api-public-read or
housekeeping reads any of them, so no rating can reach "Download my data" or a public page. No service
deletes a row, and the one update a service may make is api-admin's save of a test story; a system user may
do both (dev-seed's reset wipes and loads all three). Spec: `ai-check`.

- **`ratingConfig`**: one row per saved configuration: `version` (from 1; NONE = a tested draft, never
  live), `systemPrompt`, `areas` (`[{ key, title, guidance }]`, exactly those keys), `model`, `principles`
  (the `sharingPrinciples` version it is written against), `savedBy`, `at` (the database's time).
  api-admin creates and reads; workflow reads. A version number is used once (`ratingConfig_version`, a
  unique index); any number of drafts have none.
- **`storyRating`**: one row per rating or failed attempt: `story` (a `story` or a `ratingTestStory`),
  `file` (the transcript's `storyFile`), `config`, `main` and `areaScores` (area key to score; whole
  numbers 0 to 100), `error`, `at` (the database's time), `tookMs`. Only workflow creates; only api-admin
  reads, so workflow's create answers empty. A rating needs its story or test story to exist, and a story's
  needs its person live and bumps their fence (`storyRating_fence`); the story's delete takes it (`story_erasure_cascade`), whoever deletes it.
- **`ratingTestStory`**: `title`, `body`, `primaryFormat`, `themeRefs` and `transcript` with `story`'s and
  `storyFile`'s types and limits; `expected` `{ min, max }`, refused unless both are whole numbers 0 to
  100 and `min` is not above `max`; `expectedNote` (not blank); `heldBack`; `version` (from 1, one more each
  save, whatever is sent), `changedBy` (the staff member who last saved it) and `changedAt` (the database's
  time), both NONE until then. api-admin and workflow read; api-admin updates; no service creates or deletes.
  `ratingTestStory_save` refuses a service's update that changes any field but `expected`, `expectedNote` and
  those three, or that doesn't itself name an existing `user` as `changedBy`. Deleting a theme leaves its link on a test story.

### System (`schema-01-system.surql`)

- `_migration`, `_migrationRun`, `_migrationPending`, `_migrationReset`, `_identity`, `service`,
  `fence`: `PERMISSIONS NONE`. `_setting:current` (`environment`): everyone reads, nobody writes
  but system users. A row, not a `DEFINE PARAM` (gotchas).
- `fence`: `fence:person-<user id>`, `fence:identity-<sha256>`, `fence:theme-<theme id>`, bumped by
  events only through `fn::fence::touch`.

## Person-linked tables

Every table in the schema; `person-linked.int-spec.ts` fails if a new one isn't classified there
and here.

| Table             | Holds or links                                                                                                                                                                                                                               | Class  | On create/update                                                             | After erasure                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `user`            | the person (Clerk id until erasure)                                                                                                                                                                                                          | root   | fence; binding and erasure rules; `status` → `deleted` only by erasure       | stub: id, `createdAt`, `status`                               |
| `story`           | testimony; `submitter`                                                                                                                                                                                                                       | linked | submitter live; owner and agreement rules                                    | deleted                                                       |
| `storyStatusLog`  | a story's status history; `story`, `by`, `senderIp` (30 days), `senderEmail`, `staffEmail`                                                                                                                                                   | linked | step rules; submitter live (the pointer move)                                | deleted (cascade)                                             |
| `storySearch`     | a published story's words; `story`                                                                                                                                                                                                           | linked | events only, with the write that publishes or unpublishes the story          | deleted with the story                                        |
| `storyFile`       | one uploaded file; `person`, `story`                                                                                                                                                                                                         | linked | created by api-user, processed by workflow, cleaned by housekeeping; live    | deleted                                                       |
| `mediaJob`        | a media job about one file; `file`                                                                                                                                                                                                           | linked | api-user and workflow create; file's person live; one open per file and kind | deleted with the file                                         |
| `storyRating`     | an AI rating of a story; `story` (a test story's links nobody)                                                                                                                                                                               | linked | workflow creates; the story exists, its person live                          | deleted with the story                                        |
| `favourite`       | a heart; `person`, `story`                                                                                                                                                                                                                   | linked | person and story owner live; latest terms; story public                      | deleted                                                       |
| `idempotencyKey`  | `[service, user record, key]`; `{id, version}`                                                                                                                                                                                               | linked | user live (webhook keys exempt); people: own keys only                       | deleted; any key deleted by housekeeping once expired         |
| `submitterLimits` | per-person limits and trusted mark; `user`, `changedBy`                                                                                                                                                                                      | linked | user live; `changedBy` required from api-admin; `devSeed` dev only           | deleted                                                       |
| `submissionLog`   | recent first submissions; `person`                                                                                                                                                                                                           | linked | written by `story_limits` only; person live                                  | deleted                                                       |
| `uploadLog`       | recent uploads: when and the kind of file; `person`                                                                                                                                                                                          | linked | written by `storyFile_attach` only; person live                              | deleted                                                       |
| `fence`           | counters                                                                                                                                                                                                                                     | none   | events only; `PERMISSIONS NONE`                                              | stays (no data)                                               |
| `erasedIdentity`  | sha256 of an erased Clerk id: pseudonymous; no link, no date                                                                                                                                                                                 | kept   | api-user creates and reads; nobody updates or deletes                        | kept for ever                                                 |
| `pendingDeletion` | Bunny ids, deleted stories' folders, a Clerk id until deleted; no link                                                                                                                                                                       | kept   | erasure and story deletes; api-user and housekeeping retry and delete        | gone once done, a folder after its final pass                 |
| `staffMember`     | staff emails and roles (Staff page); no user link                                                                                                                                                                                            | none   | api-admin only; `@heisreal.today`; never the last Admin (fenced)             | removed on the Staff page; not erased (staff, not story data) |
| `blockedEmail`    | a blocked email (block list); no user link                                                                                                                                                                                                   | none   | api-admin only (api-user reads one it names); `addedBy` required             | kept until an Admin removes it (permanent)                    |
| `blockedIp`       | a blocked IP address (block list); no user link                                                                                                                                                                                              | none   | api-admin only (api-user reads one it names); `addedBy` required             | kept until an Admin removes it (permanent)                    |
| reference tables  | `ratingConfig`, `ratingTestStory`, `submissionSettings`, `themeCategory`, `theme`, `themeCatalog`, the four legal texts, `sharingPrinciples`, `preparationGuidelines`, `guidingQuestions`, `service`, `_migration*`, `_identity`, `_setting` | none   | —                                                                            | —                                                             |

- **Staff links.** `storyStatusLog.by`, the legal texts' `publishedBy` and the settings' and
  themes' `changedBy` point at staff `user` rows, which become stubs like anyone's.
  `storyStatusLog.staffEmail` holds a staff member's work email as text (like `addedBy` on the
  Staff page and block list): it goes with the story's entries, not with the staff member.
- **A new table** that holds or links person data calls `fn::person::live` on create/update, bumps
  the fence on delete, and is classified in the spec and here.

## Erasure

`fn::account::erase` (`schema-02-people.surql`) is the one erasure, run on **api-user's own login**
in one transaction (`ERASE_ACCOUNT`, `libs/database/src/lib/erasure.ts`), for "Delete my account"
(`DELETE /v1/account`, the person's withdrawal of consent) and Clerk's `user.deleted` webhook (Svix
signature, deduplicated on `svix-id`). Both answer `202`. In order:

1. The tombstone (`erasedIdentity`), even for a Clerk id with no row.
2. `pendingDeletion` rows for the person's video and audio files, and the Clerk
   account unless Clerk started it.
3. The user row becomes a stub (`status = 'deleted'`, no Clerk id, no agreements), which deletes
   their hearts. This comes first because api-user may read a story's `submitter` only once its
   owner is erased.
4. Their stories (the cascade takes status logs, AI ratings, search rows and others' hearts; each delete queues
   its picture folder), idempotency keys, `submitterLimits`, `submissionLog` and `uploadLog`.
   A story's `storyFile` rows go with it, and each takes its `mediaJob` rows.

After the commit api-user drains the queue (Bunny, picture folders, Clerk last, which ends their
sessions); a failure waits with backoff for the nightly housekeeping, and the answer is still `202`.
What remains: the stub (id, `createdAt`, `status`) and the tombstone. There is no audit log
(database review 2): who changed something last is on that row (`changedBy`, `publishedBy`). Each
erasure logs internal ids only, which the restore runbook replays; backups age out as
REQ-DAT-052 says.

- **Race-safe for the linked tables only:** a write for an erased person is refused, even from a
  session opened before; a write overlapping erasure fails at commit; erasure losing that race is
  retried. Bunny and Clerk are application ordering.
- **Accepted risk:** a stolen api-user login (REQ-DIR-026). After a restore, the erasure log keeps erased
  people erased.

Specs: `erasure`, `person-linked`, `concurrency`, api-user's `erasure`, `libs/auth`'s
`clerk-session`.

## Transactions, conflicts and retries

- **Snapshot reads.** A transaction sees the database as it was when it began, so a check in a
  permission or event can pass while another transaction commits the opposite. Only write-write
  conflicts abort. So every write that depends on or changes a person bumps
  `fence:person-<id>` (events run elevated, so no session needs rights on `fence`), and of two
  overlapping ones the second to commit fails: `Transaction conflict: … This transaction can be
retried`. One fence per person: unrelated people never conflict. The same goes for a Clerk id
  (`fence:identity-…`) and a theme (`fence:theme-…`).
- **Retry the whole command** (re-read, re-check, re-write) with a small bounded backoff
  (`retryOnConflict`, `isTransactionConflict` in `libs/database`: 3 tries in all, with an
  `Idempotency-Key` too; the retries rule, `MAX_TRIES` in `libs/logging`). The retry sees the
  committed state, so a newer legal version or an erasure now refuses it. A third try notes which
  record was fought over (`db.conflict_third_try`); a conflict on the third writes the shared
  `retry_limit` ERROR line.
- **Erasure retries like any other command** (3 tries; erasure is idempotent), and a retry
  erases the write that beat it. After the third the person sees the usual error and presses
  Delete again; nothing is half-deleted.
- **Expected conflicts:** a moderator approving while the person edits, two tabs of one person, a
  file failing while a moderator approves, two admins saving the themes or the same legal version.
- **Handle three outcomes:** rules in events throw errors (codes the APIs map); permissions give
  empty results or dropped fields; overlaps give a retryable conflict. Check what you wrote with
  `requireWritten` (it only works on tables the caller can read back).

## SurrealDB 3.2.4 gotchas

Found in testing from 2026-10-18. Each names the spec that pins it; `engine-gotchas` pins them
on scratch tables, so after an engine upgrade a failure there says which gotcha changed. Unnamed
ones are relied on by the schema and caught only by review.

**Permissions and sessions**

- A write the permissions deny returns an empty result, not an error; so does an allowed write on
  a table the caller can't read back (api-user's `DELETE … RETURN BEFORE` on stories returns `[]`).
  Field permissions drop silently; a `READONLY` change and an event `THROW` are errors.
  (`write-scope`, `service-permissions`)
- For a `service` session `$auth.id` is NONE in queries (the `service` table is
  `PERMISSIONS NONE`), and `SELECT count() FROM t GROUP ALL` with no WHERE skips a row rule that
  reads `$auth.id`. So every rule and query compares `$auth` itself (`submitter = $auth`,
  `$auth IN [service:…]`). (`engine-gotchas`; `public-view` counts every readable table without a
  WHERE)
- Events run with elevated privileges: an event fired by a person's write can write a
  `PERMISSIONS NONE` table. Events are trusted code; keep them small and deliberate.
  (`engine-gotchas`)
- A function runs with the caller's permissions in queries and permission clauses (so it sees
  nothing the caller can't: fail closed), but elevated inside events. (`engine-gotchas`)
- Row and field rules can follow links both ways without recursing (the story's rule reads
  `currentStatus.status`, the entry's rule reads `story.currentStatus`). (`public-view`)
- In a person's session, a projection aliased `id` (`<string> id AS id`) changed what `id` meant to
  the other fields of a query with subqueries and ORDER BY: api-user's story reads alias it
  `storyRef`. ORDER BY needs the ordered field selected under its own name.
- `REMOVE USER` doesn't end that user's open sessions: a restart does
  (`infra/k8s/surrealdb/README.md`). (`migration`)

**Fields and values**

- `$auth` is usable in a field `VALUE`.
- `DEFAULT` accepts a client-supplied value; server-controlled fields use `VALUE` (… `READONLY`).
  (`engine-gotchas`)
- A field `VALUE` also runs for a nested `SET` (`SET a.b = …`), with `$value` the whole new
  field and `$before` the old one. (`engine-gotchas`)
- Inside a SELECT in a field's `VALUE`, `$this` is the row that SELECT reads, not the record being
  written: bind it first (`LET $story = $this.story`; `storyStatusLog.publishedAt`). (`public-view`
  checks each story keeps its own `publishedAt`)
- Inside a subquery, a computed field's `$parent` is the outer query's record: computed fields use
  their own record's fields directly, never `$parent`. (`engine-gotchas`)
- `array<object>` items store undefined keys (nested objects refuse them), and `REMOVE FIELD` keeps
  stored values: check keys explicitly, clean up with a data script. (`engine-gotchas`)
- Inside a function a caller's bound variable shadows a `DEFINE PARAM`: nothing a caller mustn't
  control lives in a param (`_setting:current` is a row). (`engine-gotchas`)
- An event and a field `VALUE` see the query's own parameters, but a function they call does not:
  pass the parameter on as an argument (`storyFile_attach`'s `$uploaderIsAdmin`). A function the
  query calls itself does see them. (`engine-gotchas`)
- `string::trim` keeps U+FEFF (JavaScript's `trim()` strips it) and strips U+0085 (JavaScript
  keeps it): `fn::text::trimmed_length` and `trimmedTextLength` agree on both, and
  `fn::text::trimmed` (a regex: its `\s` is Unicode White_Space) strips the same set. (`story-shape`)
- The JavaScript client (`surrealdb` 2.0.8: its CBOR decoder's default `TextDecoder`) drops a U+FEFF
  at the start of any string it reads back: compare such text in the database. (`story-shape`)

**Queries and indexes**

- An element index over record links (`themeRefs.*`) makes `CONTAINS` return no rows; over strings
  it works: hence `story.themeIds`. (`engine-gotchas`)
- A query inside a closure (`$list.filter(|$x| …)`, `.map(|$t| …)`) iterates the whole table,
  never an index: `/v1/themes` sends its probes as top-level statements; related stories use one
  `CONTAINSANY` scan. (`engine-gotchas`)
- An `ORDER BY` on two fields sorts every matching row (no index order), and an `OR` in a cursor
  condition makes an index scan start at the top of the list: the public lists page on one field
  and a range. (The `OR`: `engine-gotchas`; the `ORDER BY`: the local scale test.)
- An `IF` block answers a one-row array as the row itself: wrap it in `array::flatten([…])`.
  (`engine-gotchas`)
- A correlated subquery with `ORDER BY … LIMIT 1` returned wrong rows (seen on the in-memory
  engine; a minimal case gives the right rows on RocksDB): use `array::last(… ORDER BY … ASC)` or
  `array::min`.
- Left to itself the planner may pick the wrong index (`storyStatusLog.publishedAt` names
  `WITH INDEX storyStatusLog_story`); `EXPLAIN` on a local database before trusting a plan.
- Re-defining a full-text index over rows can make the COMMIT fail with a retryable conflict: the
  migration runner retries such a step.

**Transactions and scripts** (`migration` pins each)

- A `RETURN` inside a transaction commits it early and skips the rest, wherever it hides
  (`[RETURN 1]`, `1 + RETURN 1`, `IF … THEN RETURN … END`, blocks). `BREAK`/`CONTINUE` in an `IF`
  or `FOR` block skip the rest of that block while the transaction commits. Inside a function,
  event, field or param body neither affects the caller. So data scripts follow an allow-list and
  may not contain these words, schema files are DDL only, and every step ends with its marker, is
  count-checked, and counts as rolled back only when the server refused its `COMMIT`.
- Comments end at U+0085, U+2028 and U+2029 too, so bundled files contain no control or separator
  characters and only ASCII outside strings. `/'/` is a regex literal and `r""`, `u''`, `d''`,
  `b""`, `s''` are prefixed strings: the runner refuses both, and each step ends with a nonce it
  must get back.
- A bare record path (`table:id.field`) in an `IF` fails ("Specify a database to use"): `LET` it
  first. `FOR $x IN (SELECT …)` fails: `LET` the rows, then loop. `SLEEP` needs root.
- A startup `--import-file` with `OPTION IMPORT` hangs the server, and a failing statement in it is
  only logged. `surreal import` requires `OPTION IMPORT`, which switches off events and field
  `VALUE`/`ASSERT`, so the runner uses `/rpc`.
- In a failed transaction, surrealdb.js 2.0.x's `collect()` throws "not executed due to a failed
  transaction", not the `THROW`: `runQuery` reads `.responses()` for the root cause
  (fixed in 2.1.0, surrealdb.js#689).

## Per-request person sessions (surrealdb.js)

api-user keeps one long-lived WebSocket connection per instance, signed in as
`service:api_user`, and opens a session per request (`withPersonSession` in `libs/database`, used
by `PersonSessions` in `libs/auth`):

```ts
const session = await connection.newSession(); // fresh: no identity at all
try {
  await session.authenticate(clerkToken); // throws if rejected; ns/db come from the token
  return await work(session);
} finally {
  await session.invalidate(); // 2.0.8: cancels the renewal timer
  await session.closeSession(); // detaches the session on the server
}
```

- **Never authenticate a shared session** (or the connection): requests interleave, and A's query
  runs as B.
- **Use `newSession()`, never `forkSession()`:** a fork inherits the service login, and if the
  person's token is then rejected it keeps running as `service:api_user`. A rejected token on a
  new session can run nothing. (`request-sessions` checks the safe pattern: isolated, cleaned up.)
- **2.0.8 renewal-timer leak:** a session closed without `invalidate()` keeps its renewal timer and
  later emits `error` on the connection (fixed in 2.1.0, surrealdb.js#688).
- **2.0.8 ends a person's session at their token's `exp`, even mid-query:** quick
  work uses the person's token while it lasts 10 s more; slow work (Bunny, the data download)
  always opens on a fresh 6-minute pass api-user gets from Clerk for the same session
  (`PersonSessions.run(…, 'slow')`, `libs/auth`) and stops retrying after 2 minutes.
- **Service sign-in** uses record access (`access: 'svc'`, `serviceSignIn`) so the SDK signs in
  again after reconnects and the 15-minute token expiry; 2.0.8's types don't cover it.
- One socket handles an instance's concurrency (requests are multiplexed). A session costs 4 extra
  round trips (about 2 ms locally); surrealdb.js ≥ 2.1.1's `.as(token)` over HTTP is a stateless
  alternative for simple reads, but has no interactive transactions.

## Clerk side

SurrealDB needs `ns`, `db` and `ac` claims, signed RS256 by a key it holds. GKE has no egress, so
OpenTofu pins the PEM (`clerk_jwt_public_key` in
`infra/terraform/live/dev/cluster/clerk.auto.tfvars`); there's no JWKS URL. Empty, the migration
removes `DEFINE ACCESS clerk`, so no token opens a person session.

- The default session token carries `{ "ns": "heisreal", "db": "main", "ac": "clerk", "role": …,
"email": …, "email_verified": … }` (`infra/clerk/dev.json`), so one token serves api-user's guard
  and SurrealDB. `email` (only when `email_verified`) names who added a staff member, and api-admin and api-user
  count a Moderator or Admin `role` only with a verified `@heisreal.today` one (S-5); nothing else is
  authorized by it. JWT templates were
  the fallback; not needed.
- api-user and api-admin verify the token before it reaches SurrealDB (signature,
  `exp`/`nbf`/`iat`, `iss`, `azp`, role). **SurrealDB checks neither `iss` nor `azp`:** the pinned
  key alone ties tokens to the instance, so dev and prod keys must differ (they do).
- Rejected by SurrealDB (`person-session`): expired, wrong key, `ac` = `svc` or unknown, unknown
  `sub`, other database, no `exp`, HS256 with the public key, tampered payload, erased person; an
  `id` claim can't override `AUTHENTICATE`.
- api-user creates the person's `user` row on first use (`provisionPerson`). Key rotation:
  `infra/clerk/README.md`.

## Remaining risks

- **Reconnects are untested** (the harness uses `reconnect: false`). To check against a restarted
  SurrealDB: sessions re-attach; a person session whose token expired meanwhile ends up
  invalidated, not running as the service; in-flight requests fail cleanly; the service connection
  signs in again.
- **A session opened before erasure can still read** the person's remaining rows until its token
  expires; writes are refused or conflict.
- **OWNER can still remove the guard events.** The migrator and the backup (VIEWER, reads
  everything) are trusted in-cluster system users.
- **Engine upgrades:** the gotchas without a pinning test above could change silently on a
  SurrealDB upgrade; re-check them then.
- Not yet proven on dev: Clerk's real `user.deleted` delivery, and clock skew between Clerk and the
  cluster (Clerk tokens live 60 s with `nbf` 5 s in the past).
