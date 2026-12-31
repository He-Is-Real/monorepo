-- schema-02-people.surql: people (user), their hearts, and erasure.
-- Part of the declarative schema: every schema-NN-*.surql file, applied in name order in one
-- transaction (see schema-01-system.surql).

-- ---------------------------------------------------------------- user
-- Only a reference to the Clerk user. Email, name and country live in Clerk;
-- roles live in Clerk.
-- Joel 2026-11-28 RQ-58, 2026-11-29 NA-1: the nightly housekeeping erases an account that never
-- agreed to any terms of use once it is 30 days old (fn::account::never_agreed_due), with the
-- same erasure as "Delete my account" (fn::account::erase). Its login sees only those rows, and
-- erases only them (user_never_agreed_erasure): never a row that agreed to any version, however old.
-- Its update rule leaves out the status, because the engine checks the row after the write too,
-- when it is erased; the event checks the row before.
DEFINE TABLE OVERWRITE user SCHEMAFULL PERMISSIONS
  FOR select WHERE id = $auth OR $auth IN [service:api_user, service:api_admin, service:workflow]
    OR ($auth = service:housekeeping AND fn::account::never_agreed_due(id, termsOfUse, status, createdAt)),
  FOR create WHERE $auth = service:api_user,                       -- created on first use
  -- risk: RISK-002 (api-user's login may erase any account; the backup restores the rows, not the media)
  FOR update WHERE $auth IN [service:api_user, service:api_admin]  -- erasure (status)
    -- plan 4e, SP1: the person's own session agrees to the terms of use, the testimony consent and
    -- the sharing principles (user_agreements: those six fields only)
    OR (id = $auth AND $auth.status != 'deleted')
    OR ($auth = service:housekeeping AND termsOfUse = NONE
      AND createdAt < fn::account::never_agreed_before()),
  FOR delete NONE;
-- How old an account that never agreed to the terms of use must be before the nightly clean-up
-- erases it (Joel 2026-11-28 RQ-58: 30 days after it was created).
DEFINE FUNCTION OVERWRITE fn::account::never_agreed_before() {
  RETURN time::now() - 30d;
};
-- Whether a user row is due for that erasure, from its own fields: no terms of use ever agreed
-- (termsOfUse is NONE; a person who agreed to an older version is never due, NA-1), not erased,
-- and created before fn::account::never_agreed_before(), unless it is one of dev's test accounts
-- (fn::account::dev_test_account). Takes the fields, not the record, so the user table's own rules
-- can ask it without reading the row again.
DEFINE FUNCTION OVERWRITE fn::account::never_agreed_due($id: any, $termsOfUse: any, $status: any, $createdAt: any) {
  RETURN $termsOfUse = NONE AND $status != 'deleted' AND $createdAt != NONE
    AND $createdAt < fn::account::never_agreed_before()
    AND !fn::account::dev_test_account($id);
};
-- Whether `$id` is one of dev's Clerk test accounts: dev-seed marks each with submitterLimits
-- devSeed, which submitterLimits_fence refuses anywhere but dev, so in every other environment
-- this is always false. dev-seed's newcomer account never agrees and its tests may not run for
-- weeks; erasing it would delete the shared Clerk test user.
DEFINE FUNCTION OVERWRITE fn::account::dev_test_account($id: any) {
  RETURN type::is_record($id, 'user')
    AND (SELECT VALUE devSeed FROM ONLY type::record('submitterLimits', record::id($id))) = true;
};
-- Whether a user row due for that erasure has this Clerk id, or this Clerk id's fingerprint (the
-- erasedIdentity key). For housekeeping's create rules on pendingDeletion and erasedIdentity: a
-- query in a permission clause sees every row whoever asks (engine-gotchas), so the rule is
-- spelled out here rather than left to housekeeping's user rule. The fingerprint has no index:
-- it reads every user row, for the few erasures a night.
-- Housekeeping's only write on a user row: erasing one that was due before the write.
DEFINE EVENT OVERWRITE user_never_agreed_erasure ON user
  WHEN $event = 'UPDATE' AND $auth = service:housekeeping
  THEN {
    IF !fn::account::never_agreed_due($before.id, $before.termsOfUse, $before.status, $before.createdAt)
       OR $after.status != 'deleted' {
      THROW 'never_agreed: housekeeping only erases an account that never agreed to the terms of use and is over 30 days old';
    };
  };
DEFINE FUNCTION OVERWRITE fn::account::never_agreed_clerk_id($clerkUserId: any) {
  RETURN array::len(SELECT VALUE id FROM user WHERE clerkUserId = $clerkUserId
    AND fn::account::never_agreed_due(id, termsOfUse, status, createdAt)) > 0;
};
DEFINE FUNCTION OVERWRITE fn::account::never_agreed_fingerprint($fingerprint: any) {
  RETURN array::len(SELECT VALUE id FROM user WHERE clerkUserId != NONE
    AND crypto::sha256(clerkUserId) = $fingerprint
    AND fn::account::never_agreed_due(id, termsOfUse, status, createdAt)) > 0;
};
-- The identity binding. Every person has one from creation (api-user's first use) until
-- erasure. Cleared once: by api-user's erasure, in the same update that sets the status to
-- deleted, leaving a stub (internal id + status; plan 4e: no agreement survives it).
-- Never changed otherwise, and never set again after erasure: a compromised service must not
-- point a victim's record at its own token. Housekeeping's erasure of an account that never
-- agreed (RQ-58) clears it the same way, only on a due row (user_clerk_binding).
DEFINE FIELD OVERWRITE clerkUserId   ON user TYPE option<string>
  PERMISSIONS FOR update WHERE $auth IN [service:api_user, service:housekeeping] OR $auth = NONE;
DEFINE EVENT OVERWRITE user_clerk_required ON user
  WHEN $event IN ['CREATE', 'UPDATE'] AND $after.clerkUserId = NONE AND $after.status != 'deleted'
  THEN { THROW 'clerkUserId can only be missing after erasure' };
DEFINE EVENT OVERWRITE user_clerk_binding ON user
  WHEN $event = 'UPDATE' AND $before.clerkUserId != $after.clerkUserId
   AND !(
     -- erasure: api-user clears it once, at the moment the status becomes deleted
     $after.clerkUserId = NONE AND $before.status != 'deleted' AND $after.status = 'deleted'
       AND ($auth = service:api_user
         -- RQ-58: housekeeping erases an account that never agreed, once it is due
         OR ($auth = service:housekeeping
           AND fn::account::never_agreed_due($before.id, $before.termsOfUse, $before.status, $before.createdAt)))
   )
  THEN { THROW 'clerkUserId can only be set at creation, and cleared once at erasure' };
-- Erasure is final and always leaves a stub without a Clerk id.
DEFINE EVENT OVERWRITE user_erasure_final ON user              -- also on CREATE/INSERT (round 4)
  WHEN ($event = 'UPDATE' AND $before.status = 'deleted' AND $after.status != 'deleted')
    OR ($event IN ['CREATE', 'UPDATE'] AND $after.status = 'deleted' AND $after.clerkUserId != NONE)
  THEN { THROW 'an erased user stays erased, without a clerkUserId' };
-- A system user may supply it (data loads, and tests that age an account: RQ-58's 30 days).
DEFINE FIELD OVERWRITE createdAt     ON user TYPE datetime
  VALUE $before OR (IF $auth = NONE AND $value != NONE { $value } ELSE { time::now() }) READONLY;
-- Joel, 2026-11-04/05: whether the account still exists: 'active', or 'deleted' once erased
-- (fn::account::erase), with no date and no reason. Every rule that asks "is this person
-- erased?" asks status = 'deleted' (a row without one counts as active). Final: once deleted, a
-- write that sets it back is ignored.
DEFINE FIELD OVERWRITE status ON user TYPE string DEFAULT 'active'
  VALUE IF $before = 'deleted' { 'deleted' } ELSE { $value ?? 'active' }
  ASSERT $value IN ['active', 'deleted'];
DEFINE INDEX OVERWRITE user_clerk    ON user FIELDS clerkUserId UNIQUE;
-- Plan 4e: what the person agreed to, each a pointer to a version with the database's time of
-- agreeing (fn::legal::check_pointer has the rules). termsOfUse: before using the account (one
-- "I am 18 or over and agree to the terms of use"; NONE until then: api-user creates the row on
-- first use, and only the person's own session can agree). testimonyConsent: NONE until their
-- first testimony; it covers every story they submit. sharingPrinciples (SP1): the same, beside
-- the testimony consent. Each moves forward to the latest version when the person re-agrees, and
-- is cleared only by erasure (fn::account::erase).
DEFINE FIELD OVERWRITE termsOfUse       ON user TYPE option<record<termsOfUseAgreement>>;
DEFINE FIELD OVERWRITE termsOfUseAgreedAt ON user TYPE option<datetime>
  VALUE IF $this.termsOfUse = NONE { NONE } ELSE IF $value != $before { time::now() } ELSE { $before };
DEFINE FIELD OVERWRITE testimonyConsent ON user TYPE option<record<testimonyConsent>>;
DEFINE FIELD OVERWRITE testimonyConsentAgreedAt ON user TYPE option<datetime>
  VALUE IF $this.testimonyConsent = NONE { NONE } ELSE IF $value != $before { time::now() } ELSE { $before };
DEFINE FIELD OVERWRITE sharingPrinciples ON user TYPE option<record<sharingPrinciples>>;
DEFINE FIELD OVERWRITE sharingPrinciplesAgreedAt ON user TYPE option<datetime>
  VALUE IF $this.sharingPrinciples = NONE { NONE } ELSE IF $value != $before { time::now() } ELSE { $before };
DEFINE EVENT OVERWRITE user_agreements ON user
  WHEN $event IN ['CREATE', 'UPDATE']
  THEN {
    LET $erasing = $before.status != 'deleted' AND $after.status = 'deleted';
    IF $after.status = 'deleted' AND ($after.termsOfUse != NONE OR $after.testimonyConsent != NONE
       OR $after.sharingPrinciples != NONE) {
      THROW 'agreement_kept: an erased account keeps no agreement (plan 4e)';
    };
    fn::legal::check_pointer('termsOfUseAgreement', $after.id, $before.termsOfUse, $after.termsOfUse,
      $before.termsOfUseAgreedAt, $after.termsOfUseAgreedAt, $erasing);
    fn::legal::check_pointer('testimonyConsent', $after.id, $before.testimonyConsent,
      $after.testimonyConsent, $before.testimonyConsentAgreedAt, $after.testimonyConsentAgreedAt, $erasing);
    fn::legal::check_pointer('sharingPrinciples', $after.id, $before.sharingPrinciples,
      $after.sharingPrinciples, $before.sharingPrinciplesAgreedAt, $after.sharingPrinciplesAgreedAt, $erasing);
    -- The person's own session writes nothing else on their row.
    IF $auth = $after.id AND ($before.clerkUserId != $after.clerkUserId
       OR $before.status != $after.status) {
      THROW 'a person agrees on their own row; nothing else there is theirs to change';
    };
  };
-- An erased Clerk id never gets a row again, whoever writes it (erasedIdentity below). A token
-- minted before erasure lives 60 s, and a Clerk user whose deletion failed can still sign in, so
-- api-user's first-use create (provisionPerson) is refused here.
-- Both sides write fence:identity-<fingerprint>, so a first-use create racing the erasure of a Clerk
-- id it can't see yet (Clerk's user.deleted for someone who never used the API) conflicts at commit;
-- the retry then sees the tombstone, or the erasure's retry sees the row and erases it.
DEFINE EVENT OVERWRITE user_not_erased_identity ON user
  WHEN $event IN ['CREATE', 'UPDATE'] AND $after.clerkUserId != NONE
   AND $after.clerkUserId != $before.clerkUserId
  THEN {
    fn::fence::touch('identity', crypto::sha256($after.clerkUserId));
    IF record::exists(type::record('erasedIdentity', crypto::sha256($after.clerkUserId))) {
      THROW 'identity_erased: this Clerk account was deleted';
    };
  };
-- Every table holding or linking person data (directly or through story) refuses a new or
-- changed row for a person who doesn't exist or is erased, and bumps that person's fence, so a
-- write racing erasure conflicts at commit. A delete that bumps the person's fence does so without
-- the live check, since erasure deletes an erased person's rows (as story_fence does). The
-- per-table list is the classification in
-- integration/person-linked.int-spec.ts, which fails if a table is added without being
-- classified. A new table that holds or links person data calls this on create and update.
DEFINE FUNCTION OVERWRITE fn::person::live($user: option<record<user>>) {
  IF $user = NONE OR !record::exists($user) OR $user.status = 'deleted' {
    THROW 'this row belongs to a person who doesn’t exist or has been erased';
  };
  fn::fence::touch('person', $user);
};
DEFINE EVENT OVERWRITE user_fence ON user                         -- erasure, binding changes
  WHEN $event IN ['CREATE', 'UPDATE'] THEN { fn::fence::touch('person', $after.id) };

-- ---------------------------------------------------------------- favourite (M2: hearts)
-- A person's hearts: their private favourites list (founder, 2026-10-25). Only the person who
-- hearted a story can read the row: no service login, and not the story's owner (who will see a
-- count per story on their profile later, never who gave it: not built). Planned: that count is
-- a counter in its own table, kept by favourite_rules, never on story (it would bump
-- story.version); the owner reads only the number. One per person and story. A heart needs the person to have
-- agreed to the latest terms of use (plan 4e: their own write) and a story that is public now
-- (approved: its newest status entry). A story that stops being public later keeps the
-- heart, but lists show public stories only, so it no longer shows. Person-linked twice: a new
-- heart fences both the person and the story's owner. Erasure deletes the person's hearts
-- (user_erasure_favourites), and deleting a story deletes the hearts on it (story_erasure_cascade). Nothing about a heart changes after it is made.
-- Joel, 2026-11-05: the id is a ULID, which starts with the moment the heart was made, so
-- there is no separate date: the list sorts and pages by id, and "Download my data" reads the
-- time back with time::from_ulid. favourite_rules refuses an id that isn't a ULID made just now,
-- so nobody can backdate a heart. The list uses favourite_unique's person prefix (no index can
-- cover the id; timed on a local database, 2026-11-05: about 2 ms for 250 hearts, 40 ms for 5,000).
DEFINE TABLE OVERWRITE favourite SCHEMAFULL PERMISSIONS        -- id = favourite:<ulid>
  FOR select, delete WHERE person = $auth,
  FOR create WHERE person = $auth AND $auth.status != 'deleted',
  FOR update NONE;
DEFINE FIELD OVERWRITE person    ON favourite TYPE record<user> READONLY;
DEFINE FIELD OVERWRITE story     ON favourite TYPE record<story> READONLY;
DEFINE INDEX OVERWRITE favourite_unique ON favourite FIELDS person, story UNIQUE;  -- and the list
DEFINE INDEX OVERWRITE favourite_story  ON favourite FIELDS story;              -- story deletion
-- Whether a heart's id is a ULID whose time is within 5 seconds of the database's clock, either
-- way (the API's clock and the database's may differ a little).
DEFINE FUNCTION OVERWRITE fn::favourite::made_now($id: record<favourite>) {
  LET $key = record::id($id);
  IF !type::is_string($key) OR !string::matches($key, '^[0-7][0-9A-HJKMNP-TV-Z]{25}$') { RETURN false };
  LET $at = time::from_ulid($key);
  RETURN $at > time::now() - 5s AND $at < time::now() + 5s;
};
DEFINE EVENT OVERWRITE favourite_rules ON favourite
  WHEN true THEN {
    IF $event = 'DELETE' { fn::fence::touch('person', $before.person) }      -- erasure: no live check
    ELSE {
      fn::person::live($after.person);
      IF $event = 'CREATE' AND !fn::favourite::made_now($after.id) {
        THROW 'favourite_id: a heart’s id is a ULID made just now (R14)';
      };
      IF $auth != NONE { fn::legal::require_terms($after.person) };
      IF fn::story::status_of($after.story) != 'approved' {
        THROW 'favourite_not_published: only a public story can be hearted';
      };
      -- The story's owner too (Codex, #117): a heart racing their erasure, which deletes the
      -- story and the hearts on it, then conflicts at commit instead of outliving the story.
      fn::person::live($after.story.submitter);
    };
  };
DEFINE EVENT OVERWRITE user_erasure_favourites ON user
  WHEN $event = 'UPDATE' AND $before.status != 'deleted' AND $after.status = 'deleted'
  THEN { DELETE favourite WHERE person = $after.id };

-- ---------------------------------------------------------------- erasedIdentity (deletion tombstone)
-- id = erasedIdentity:<sha256 of the Clerk user id>: a retained fingerprint of an erased identity,
-- and nothing else (no date, no user link). It is not anonymous: whoever holds the Clerk id can
-- hash it and match the row, so it stays personal data (pseudonymous), kept on purpose and named
-- in the privacy notes. Written by the erasure (fn::account::erase), even for a Clerk id that
-- never had a row (Clerk's user.deleted for someone who never used the API).
-- user_not_erased_identity refuses that Clerk id for ever after, so a still-valid token can't
-- recreate the person (#44's reproduction). Kept: dropping one would let a leftover Clerk account
-- back in. Only api-user's login reads it. api-user's creates it, and housekeeping's (its erasure
-- of an account that never agreed, RQ-58) only for the Clerk id of a user row due for that
-- erasure, before the row is cleared (fn::account::never_agreed_fingerprint).
DEFINE TABLE OVERWRITE erasedIdentity SCHEMAFULL PERMISSIONS
  FOR select WHERE $auth = service:api_user,
  FOR create WHERE $auth = service:api_user
    OR ($auth = service:housekeeping AND fn::account::never_agreed_fingerprint(record::id(id))),
  FOR update, delete NONE;
DEFINE EVENT OVERWRITE erasedIdentity_fingerprint ON erasedIdentity
  WHEN $event = 'CREATE'
  THEN {
    IF !string::matches(<string> record::id($after.id), '^[0-9a-f]{64}$') {
      THROW 'an erased identity is a sha256 fingerprint only';
    };
    fn::fence::touch('identity', record::id($after.id));        -- see user_not_erased_identity
  };

-- ---------------------------------------------------------------- pendingDeletion
-- What must still be deleted outside the database, written in the transaction that made it
-- needed and deleted row by row once done: kind 'bunny_video' (a Stream video api-user made: an
-- erased person's video and audio storyFile rows, never seeded media), 'image' (a deleted story's whole folder in
-- the images storage zone, `stories/<story id>/`: only story_picture_folder writes these, keyed
-- by the story, M2 plan PR 10), 'clerk_user' (the Clerk account, for "Delete my account", which is
-- also how a person withdraws all consent (plan 4e); the only place a Clerk id outlives erasure,
-- until Clerk confirms). No person link:
-- the person or story is gone. api-user deletes an erasure's rows straight after the commit; the
-- nightly housekeeping retries the rest. A failed try counts in `attempts` and waits
-- (fn::erasure::retry_after), so rows that keep failing go to the back and never hold up the
-- others. finalPassAt (folders only): an upload through a picture's link may still finish until then, so a
-- delete before it leaves the row, due again at finalPassAt (pendingDeletion_done), and only a
-- delete from then on removes it; a repeat delete of the id moves it later (story_picture_folder),
-- which also refuses the id to anyone but a system user while the row is queued. Only api-user and housekeeping read, delete or count tries on it;
-- only api-user's erasure writes rows itself (never an 'image' one), and housekeeping's erasure of
-- an account that never agreed (RQ-58) only a 'clerk_user' row naming the Clerk id of a user row
-- due for that erasure, before the row is cleared (fn::account::never_agreed_clerk_id).
DEFINE TABLE OVERWRITE pendingDeletion SCHEMAFULL PERMISSIONS
  FOR select, update WHERE $auth IN [service:api_user, service:housekeeping],
  FOR delete WHERE $auth IN [service:api_user, service:housekeeping]
    AND (finalPassAt = NONE OR finalPassAt <= time::now()),
  FOR create WHERE ($auth = service:api_user AND kind != 'image')
    OR ($auth = service:housekeeping AND kind = 'clerk_user'
      AND fn::account::never_agreed_clerk_id(ref));
DEFINE FIELD OVERWRITE kind ON pendingDeletion TYPE string READONLY
  ASSERT $value IN ['bunny_video', 'image', 'clerk_user'];
DEFINE FIELD OVERWRITE ref  ON pendingDeletion TYPE string READONLY
  ASSERT string::len($value) > 0 AND string::len($value) <= 500;
DEFINE FIELD OVERWRITE at   ON pendingDeletion TYPE datetime VALUE $before OR time::now() READONLY;
DEFINE FIELD OVERWRITE attempts      ON pendingDeletion TYPE int DEFAULT 0 ASSERT $value >= 0;
DEFINE FIELD OVERWRITE nextAttemptAt ON pendingDeletion TYPE datetime DEFAULT time::now();
DEFINE FIELD OVERWRITE finalPassAt   ON pendingDeletion TYPE option<datetime>
  PERMISSIONS FOR update NONE;                                  -- set by the event only
DEFINE INDEX OVERWRITE pendingDeletion_due ON pendingDeletion FIELDS nextAttemptAt;
-- A deleted story's folder's queue key: one row per folder, however many deletes ask for it.
DEFINE FUNCTION OVERWRITE fn::erasure::folder_key($story: record<story>) {
  RETURN 'image-' + <string> record::id($story);
};
-- How long after a story's deletion its folder's last delete waits: past the end of the slowest
-- picture upload a link given out just before could still finish (fn::upload::longest_link: a PUT
-- started within its 10 minutes may run for the longest picture time an Admin can set), with 5
-- minutes' room.
DEFINE FUNCTION OVERWRITE fn::erasure::final_pass_after() {
  RETURN fn::upload::longest_link() + 5m;
};
-- One queued deletion is done (`$key`): the row goes, unless its final pass is still to come,
-- when it waits for that instead, its tries unchanged.
DEFINE FUNCTION OVERWRITE fn::erasure::pending_done($key: string) {
  LET $row = type::record('pendingDeletion', $key);
  IF $row.finalPassAt != NONE AND $row.finalPassAt > time::now() {
    UPDATE $row SET nextAttemptAt = finalPassAt RETURN NONE;
  } ELSE {
    DELETE $row;
  };
};
-- How long a queued deletion waits after its $attempts-th failed try: 1 h,
-- then doubling, at most a week. Set together with the count, from its value before the try.
DEFINE FUNCTION OVERWRITE fn::erasure::retry_after($attempts: int) {
  RETURN duration::from_hours(<int> math::min([math::pow(2, $attempts), 168]));
};

-- ---------------------------------------------------------------- EraseAccount
-- The database half of erasing a person, in the caller's transaction: api-user's ERASE_ACCOUNT
-- (libs/database erasure.ts, on its own login), for "Delete my account" (which is also how a person
-- withdraws all consent, plan 4e) and Clerk's user.deleted. Answers [user, keys]:
-- the erased user (or NONE: already erased, or never known) and the pendingDeletion keys written.
-- - The erased-identity tombstone: the sha256 of the Clerk id, written even when nobody has
--   that id, so provisioning refuses it from now on (user_not_erased_identity).
-- - What must go outside the database: each of the person's video and audio files (storyFile,
--   bunny_video, read before their stories' deletes take the rows), each of their stories' picture
--   folders (image: queued by the story's own delete, story_picture_folder, from the story rows,
--   so a deleted row can't hide one), and,
--   unless Clerk has already deleted the person ($reason clerk_user_deleted), their Clerk account.
-- - Then the user row becomes a stub and their own hearts go with it
--   (user_erasure_favourites); then the stories (the cascade takes their status log and others'
--   hearts, and their files' records), idempotency keys, limits and the submission and upload logs. The stub's status is 'deleted',
--   with no date and no reason ($reason only decides whether the Clerk account is queued).
-- Plan 4e: the stub keeps no agreement (the terms, testimony and sharing principles pointers are cleared with it), and
-- nothing else kept (the tombstone) records consent. On a caller's own
-- permissions (api-user's rights are exactly these); anyone else's leave nothing done.
-- Housekeeping's login runs it too, for an account that never agreed to the terms of use and is 30
-- days old (Joel 2026-11-28 RQ-58, 2026-11-29 NA-1; apps/housekeeping never-agreed.ts): its rules
-- let it read and erase only such a row, write its tombstone and queue its Clerk account. Such an
-- account has no stories, files or hearts (each needs the terms first), so nothing else opens.
-- Accepted risk (REQ-DIR-026): api-user's own login can erase anyone's account. A backup recovers
-- the database rows in its export, not the Bunny media or the Clerk account erasure queues for
-- deletion.
DEFINE FUNCTION OVERWRITE fn::account::erase($clerkUserId: string, $reason: string) {
  LET $fingerprint = type::record('erasedIdentity', crypto::sha256($clerkUserId));
  IF !record::exists($fingerprint) { CREATE $fingerprint RETURN NONE };
  LET $u = (SELECT VALUE id FROM user WHERE clerkUserId = $clerkUserId AND status != 'deleted')[0];
  LET $media = (SELECT VALUE { kind: 'bunny_video', ref: <string> record::id(id) }
    FROM storyFile WHERE $u != NONE AND person = $u AND format != 'image');
  LET $account = IF $u = NONE OR $reason = 'clerk_user_deleted' { [] }
    ELSE { [{ kind: 'clerk_user', ref: $clerkUserId }] };
  LET $pending = IF array::len(array::concat($media, $account)) = 0 { [] }
    ELSE { (INSERT INTO pendingDeletion array::concat($media, $account) RETURN VALUE record::id(id)) };
  -- Each story's picture folder is queued by its delete (story_picture_folder), one per story.
  -- api-user can't read stories, so their keys are the folder rows written from here on (one
  -- another delete committed in the same instant may join them: trying it early is harmless).
  LET $since = time::now();
  IF $u != NONE {
    -- The stub first: api-user reads a story's submitter only once its owner is erased
    -- (the story table's field rule), which the story delete below needs.
    UPDATE $u SET status = 'deleted', clerkUserId = NONE,
      termsOfUse = NONE, testimonyConsent = NONE, sharingPrinciples = NONE;
    DELETE story WHERE submitter = $u;              -- cascades the status log, hearts and files
    DELETE idempotencyKey WHERE record::id(id)[1] = $u;   -- keys are scoped by user record
    DELETE submitterLimits WHERE user = $u;         -- Their limits and trusted mark
    DELETE submissionLog WHERE person = $u;         -- Their recent submissions
    DELETE uploadLog WHERE person = $u;             -- Their recent uploads
    DELETE storyFile WHERE person = $u;             -- Any file record left (queued above)
  };
  LET $folders = IF $u = NONE { [] } ELSE { (SELECT VALUE record::id(id) FROM pendingDeletion
    WHERE kind = 'image' AND at >= $since) };
  RETURN [$u, array::concat($pending, $folders)];
};

-- ---------------------------------------------------------------- staffMember (Staff page; Joel 2026-11-11)
-- The list of staff the Admins see and edit on the Staff page. Clerk is
-- the source of truth for roles: each staff member's role is on their Clerk account
-- (publicMetadata.role) and travels in their session token, so no authorization reads this
-- table. api-admin writes the role to Clerk first, then this row. One row per email; the id is
-- the email, lower-case (staffMember:`ann@heisreal.today`).
--   email: lower-case, @heisreal.today only ("just enforce @heisreal.today domain emails");
--   role: 'Moderator' or 'Admin' (the Clerk role it was given);
--   addedBy: the email of the Admin who added them (from their session token), NONE when the
--     deploy's baseline step added them; addedAt: when they were added.
-- Only api-admin's login reads or writes it, and only for an Admin (it checks the role);
-- the migrator as a system user. Not personal story data: staff work emails, not on the
-- erasure checklist.
-- Never the last Admin: removing or demoting the last row with role 'Admin' is refused, and
-- each such change bumps fence:staff-admins, so two overlapping ones can't each remove "the
-- other" Admin (the second to commit conflicts and its retry sees the first). System users (the
-- migrator, an operator wiping dev data) aren't held to it.
DEFINE TABLE OVERWRITE staffMember SCHEMAFULL PERMISSIONS
  FOR select, create, update, delete WHERE $auth = service:api_admin;
DEFINE FIELD OVERWRITE email ON staffMember TYPE string
  ASSERT string::len($value) <= 254 AND string::is_email($value)
    AND $value = string::lowercase($value)
    AND string::ends_with($value, '@heisreal.today')
    AND $value = record::id($this.id);
DEFINE FIELD OVERWRITE role ON staffMember TYPE string ASSERT $value IN ['Moderator', 'Admin'];
DEFINE FIELD OVERWRITE addedBy ON staffMember TYPE option<string> READONLY
  ASSERT $value = NONE OR (string::len($value) <= 254 AND string::is_email($value));
DEFINE FIELD OVERWRITE addedAt ON staffMember TYPE datetime VALUE $before OR time::now() READONLY;
DEFINE INDEX OVERWRITE staffMember_email ON staffMember FIELDS email UNIQUE;
DEFINE EVENT OVERWRITE staffMember_last_admin ON staffMember
  WHEN $auth != NONE AND $before.role = 'Admin' AND ($event = 'DELETE' OR $after.role != 'Admin')
  THEN {
    fn::fence::touch('staff', 'admins');
    IF count(SELECT VALUE id FROM staffMember WHERE role = 'Admin') = 0 {
      THROW 'staff:last_admin';
    };
  };

-- ---------------------------------------------------------------- blockedEmail, blockedIp (block list; Joel 2026-11-11)
-- The block list (Joel 2026-11-11: "ips and emails in plain text for admins to blacklist"; m3-plan-and-m2-
-- extras.html, "Block list"). Admins keep it at /admin/block-list, through api-admin. A blocked
-- email can't create an account or send a story; a blocked IP address can't send a story;
-- reading is never blocked. An entry is permanent ("blacklist permanently"): it stays until an
-- Admin removes it, even after the person deletes their account, so it is not person-linked and
-- not on the erasure checklist (the privacy notice says so). Each entry keeps who added it and
-- when, and an optional note on why (Joel 2026-11-22; block-list-notes.html).
--   id = the value itself, lower-case (blockedEmail:`ann@example.com`, blockedIp:`203.0.113.7`;
--     an IPv6 address in its short form, as api-admin writes it), so each is listed once;
--   addedBy: the email of the Admin who added it (from their session token), as on the Staff
--     page; NONE only from a system user; addedAt: when.
--   note: why it is blocked, for other Admins (Joel 2026-11-22): plain text, trimmed,
--     1-500 characters, or NONE ("No note yet": blank is allowed for a fast ban wave, filled in
--     later). It is personal data about the blocked person: only api-admin reads it (a field
--     permission, so api-user's one-row check never sees it), and it goes with the entry.
-- Who reads and writes: api-admin's login, for an Admin only (it checks the role).
-- api-user enforces the block when an account is first used and when a story is sent, so its
-- login may read ONE row, the one it names in the query's $blockCheck parameter (an exact
-- email or address): it can ask "is this one blocked?" but can't list the block list. Nobody
-- else reads it, people and Moderators included. api-admin may change only the note (no
-- record of who edited it); the value, adder and date are read-only.
DEFINE TABLE OVERWRITE blockedEmail SCHEMAFULL PERMISSIONS
  FOR select WHERE $auth = service:api_admin
    OR ($auth = service:api_user AND email = $blockCheck),
  FOR create, update, delete WHERE $auth = service:api_admin;
DEFINE FIELD OVERWRITE email ON blockedEmail TYPE string READONLY
  ASSERT string::len($value) <= 254 AND string::is_email($value)
    AND $value = string::lowercase($value)
    AND $value = record::id($this.id);
DEFINE FIELD OVERWRITE addedBy ON blockedEmail TYPE option<string> READONLY
  ASSERT $value = NONE OR (string::len($value) <= 254 AND string::is_email($value));
DEFINE FIELD OVERWRITE addedAt ON blockedEmail TYPE datetime VALUE $before OR time::now() READONLY;
DEFINE FIELD OVERWRITE note ON blockedEmail TYPE option<string>
  ASSERT $value = NONE OR (string::len($value) >= 1 AND string::len($value) <= 500
    AND string::trim($value) = $value)
  PERMISSIONS FOR select, create, update WHERE $auth = service:api_admin;
DEFINE INDEX OVERWRITE blockedEmail_email ON blockedEmail FIELDS email UNIQUE;
DEFINE EVENT OVERWRITE blockedEmail_by ON blockedEmail
  WHEN $event = 'CREATE' AND $auth != NONE AND $after.addedBy = NONE
  THEN { THROW 'a block names the admin who added it (addedBy)' };

DEFINE TABLE OVERWRITE blockedIp SCHEMAFULL PERMISSIONS
  FOR select WHERE $auth = service:api_admin
    OR ($auth = service:api_user AND ip = $blockCheck),
  FOR create, update, delete WHERE $auth = service:api_admin;
DEFINE FIELD OVERWRITE ip ON blockedIp TYPE string READONLY
  ASSERT string::len($value) <= 45 AND string::is_ip($value)
    AND $value = string::lowercase($value)
    AND $value = record::id($this.id);
DEFINE FIELD OVERWRITE addedBy ON blockedIp TYPE option<string> READONLY
  ASSERT $value = NONE OR (string::len($value) <= 254 AND string::is_email($value));
DEFINE FIELD OVERWRITE addedAt ON blockedIp TYPE datetime VALUE $before OR time::now() READONLY;
DEFINE FIELD OVERWRITE note ON blockedIp TYPE option<string>
  ASSERT $value = NONE OR (string::len($value) >= 1 AND string::len($value) <= 500
    AND string::trim($value) = $value)
  PERMISSIONS FOR select, create, update WHERE $auth = service:api_admin;
DEFINE EVENT OVERWRITE blockedIp_by ON blockedIp
  WHEN $event = 'CREATE' AND $auth != NONE AND $after.addedBy = NONE
  THEN { THROW 'a block names the admin who added it (addedBy)' };

-- Later milestones add (same file): seen edges (dropped), donor/donation (M4),
-- helped/concern edges + trust/quality fields (M6), embedOrigin (M8).
