import { isPublished, STORY_STATUS } from '@heisreal/database';
import type { SurrealQueryable } from 'surrealdb';
import { RefusedError } from './config';
import type { SeedVars } from './plan';
import { TEST_STAFF_SUFFIX } from './staff';

/**
 * The reset: one transaction that refuses to run anywhere but dev, wipes the content
 * tables and loads the dataset. All or nothing: a failure leaves dev as it was.
 *
 * It runs as `dev_seed`, a dev-only system user (EDITOR; created by SurrealDB's startup init only
 * when OpenTofu's dev_seed_login is on). A system user skips table permissions, but every event
 * still runs: the story types and shapes, the status log's steps and the approval
 * gate all hold, exactly as for the services. A system user names who added each status
 * entry (person or moderator), and when, so the log reads as if they had. Agreements are real (plan 4e): every
 * fixture person has agreed to the latest terms of use, testimony consent and sharing principles (their pointers on
 * the user row; a system user may set them), so the published stories pass the real rules. A
 * pointer is moved only when it isn't on the latest version already, so a reset keeps the time
 * they agreed. No fixture story has the social media sharing consent: no dummy story may be
 * shared beyond the dev site.
 *
 * dev's Clerk test accounts (the dataset's testAccounts) are marked trusted submitters
 * and, like the fixture people, agree to the latest of each text.
 * Its newcomer accounts (newcomerAccounts) get a new row that has agreed to nothing, so their
 * next sign-in meets the terms step, marked as dev-seed's so the nightly housekeeping never erases
 * them as accounts that never agreed (RQ-58). Its staff test accounts (staff.ts) are treated like
 * test accounts and are on the staff list.
 *
 * Wiped: story (every story, hand-made ones too: dev is for trying things, and resets are expected;
 * DVR-1 A), and through its cascade its status log and storyFile rows,
 * idempotencyKey, the AI check's ratings, configurations and test stories (schema-07),
 * every theme and every category
 * but Other (which can't be deleted). Kept: people who aren't
 * fixtures (Clerk sign-ins), the legal texts' versions, settings, the upload and submission
 * logs (so the limits hold) and the migration ledger. Fixture people are `user:seed_*`; ones no
 * longer in the dataset are removed.
 *
 * The script text is fixed: the dataset only ever arrives as bound variables (SeedVars).
 */
export const RESET_SQL = /* surql */ `
BEGIN TRANSACTION;

LET $setting = (SELECT environment FROM ONLY _setting:current);
IF $setting.environment != 'dev' {
  THROW 'dev-seed: this database is not dev (_setting:current), so nothing was changed';
};
LET $terms = fn::legal::latest('termsOfUseAgreement');
LET $testimony = fn::legal::latest('testimonyConsent');
LET $principles = fn::legal::latest('sharingPrinciples');
IF $terms = NONE OR $testimony = NONE OR $principles = NONE {
  THROW 'dev-seed: this database has no terms of use, testimony consent (data/0002) or sharing principles (data/0004), so nothing was changed';
};
LET $written_against = (SELECT VALUE id FROM ONLY type::record('sharingPrinciples', $aiConfig.principles));
IF $written_against = NONE {
  THROW 'dev-seed: ai-config.json: principles is not a version of the Sharing Principles in this database, so nothing was changed';
};

DELETE storyRating RETURN NONE;
DELETE ratingConfig RETURN NONE;
DELETE ratingTestStory RETURN NONE;
DELETE story RETURN NONE;
DELETE idempotencyKey RETURN NONE;
DELETE theme RETURN NONE;
DELETE themeCategory WHERE id != themeCategory:other RETURN NONE;
UPSERT themeCategory:other SET name = 'Other' RETURN NONE;
LET $fixtures = array::concat($people, [$moderator]);
DELETE user WHERE string::starts_with(<string> record::id(id), 'seed_')
  AND record::id(id) NOT IN $fixtures RETURN NONE;

-- Plan 4e, SP1: each fixture person has agreed to the latest terms of use, testimony consent and
-- sharing principles.
FOR $u IN $fixtures {
  LET $user = type::record('user', $u);
  -- Every person has a Clerk id; a fixture's is made up ('fixture_' + its id: Clerk's ids start
  -- user_), so nobody can sign in as them.
  UPSERT $user SET clerkUserId = 'fixture_' + $u RETURN NONE;
  UPDATE $user SET termsOfUse = $terms, termsOfUseAgreedAt = time::now()
    WHERE termsOfUse != $terms RETURN NONE;
  UPDATE $user SET testimonyConsent = $testimony, testimonyConsentAgreedAt = time::now()
    WHERE testimonyConsent != $testimony RETURN NONE;
  UPDATE $user SET sharingPrinciples = $principles, sharingPrinciplesAgreedAt = time::now()
    WHERE sharingPrinciples != $principles RETURN NONE;
};
-- D112: dev's Clerk test accounts are trusted submitters (no open-drafts or weekly limit), so the
-- limits don't interfere with testing. Their account row is made here if they haven't signed in
-- yet (the same row api-user would make). devSeed marks it as dev-seed's; the database refuses
-- that anywhere but dev.
FOR $clerk IN $testAccounts {
  LET $found = (SELECT VALUE id FROM user WHERE clerkUserId = $clerk)[0];
  LET $u = IF $found != NONE { $found } ELSE {
    (CREATE ONLY user CONTENT { clerkUserId: $clerk } RETURN id).id
  };
  UPSERT type::record('submitterLimits', record::id($u))
    SET user = $u, trusted = true, devSeed = true RETURN NONE;
  -- C1 (Joel, 2026-11-01): they have agreed to the latest of each text
  -- too, so the behavioural suites work after every reset.
  UPDATE $u SET termsOfUse = $terms, termsOfUseAgreedAt = time::now()
    WHERE termsOfUse != $terms RETURN NONE;
  UPDATE $u SET testimonyConsent = $testimony, testimonyConsentAgreedAt = time::now()
    WHERE testimonyConsent != $testimony RETURN NONE;
  UPDATE $u SET sharingPrinciples = $principles, sharingPrinciplesAgreedAt = time::now()
    WHERE sharingPrinciples != $principles RETURN NONE;
};
-- Plan 4e: dev's newcomer test accounts have agreed to nothing, on every run. Each reset remakes
-- the account's row, so it is new (createdAt now) and has agreed to nothing, and marks it as
-- dev-seed's (submitterLimits devSeed, dev only), so the nightly housekeeping never erases it as
-- an account that never agreed (RQ-58: fn::account::never_agreed_due) however long it is until
-- the next run. If it was erased anyway (before this rule, or by hand), its tombstone and its
-- queued Clerk deletion go too, so the shared Clerk test user is never deleted and can always
-- sign in again.
FOR $clerk IN $newcomerAccounts {
  LET $old = (SELECT VALUE id FROM user WHERE clerkUserId = $clerk);
  DELETE submitterLimits WHERE user IN $old RETURN NONE;
  DELETE user WHERE id IN $old RETURN NONE;
  DELETE type::record('erasedIdentity', crypto::sha256($clerk)) RETURN NONE;
  DELETE pendingDeletion WHERE kind = 'clerk_user' AND ref = $clerk RETURN NONE;
  LET $u = (CREATE ONLY user CONTENT { clerkUserId: $clerk } RETURN id).id;
  CREATE type::record('submitterLimits', record::id($u))
    SET user = $u, devSeed = true RETURN NONE;
};
-- DVT1: the staff test accounts are on the staff list as in Clerk (staff.ts), and an older test
-- address is not.
FOR $s IN $staff {
  UPSERT type::record('staffMember', $s.email) SET email = $s.email, role = $s.role RETURN NONE;
};
DELETE staffMember WHERE string::ends_with(email, '${TEST_STAFF_SUFFIX}')
  AND email NOT IN $staff.map(|$s| $s.email) RETURN NONE;
FOR $c IN $categories {
  CREATE type::record('themeCategory', $c.id) CONTENT { name: $c.name } RETURN NONE;
};
FOR $t IN $themes {
  CREATE type::record('theme', $t.id) CONTENT {
    name: $t.name, category: type::record('themeCategory', $t.category),
    highlighted: $t.highlighted
  } RETURN NONE;
};
-- An admin page opened before the reset must reload before saving (themes plan v3, A2).
UPSERT themeCatalog:current SET changedBy = NONE RETURN NONE;

-- The AI check's first configuration and its test stories, from the two private files. savedBy names
-- the fixture moderator, because the files name nobody.
CREATE type::record('ratingConfig', $aiConfig.id) CONTENT object::extend($aiConfig.row, {
  version: 1, principles: $written_against, savedBy: type::record('user', $moderator)
}) RETURN NONE;
FOR $s IN $testStories {
  CREATE type::record('ratingTestStory', $s.id) CONTENT object::extend($s.row, {
    themeRefs: $s.themes.map(|$t| type::record('theme', $t))
  }) RETURN NONE;
};

FOR $s IN $stories {
  LET $story = type::record('story', $s.id);
  LET $submitter = type::record('user', $s.submitter);
  CREATE $story CONTENT object::extend($s.draft, {
    submitter: $submitter,
    themeRefs: $s.draft.themeRefs.map(|$t| type::record('theme', $t))
  }) RETURN NONE;
  -- R12: its uploads, as storyFile rows of its own that the story points at (a story points only
  -- at its own rows, system users too).
  FOR $f IN [$s.media, $s.image] {
    IF $f != NONE {
      CREATE type::record('storyFile', $f.key) CONTENT object::extend($f.row, {
        story: $story, person: $submitter
      }) RETURN NONE;
    };
  };
  -- The picture first: one set on an audio story that already has its file asks for a new
  -- picture video, and dev-seed's files are never re-rendered.
  IF $s.image != NONE {
    UPDATE $story SET image = { file: type::record('storyFile', $s.image.key) }
      RETURN NONE;
    -- The wipe above queued this story's picture folder for deletion, and the reset has just put
    -- the picture back there (pictures.ts): the nightly housekeeping must not delete it.
    DELETE type::record('pendingDeletion', fn::erasure::folder_key($story)) RETURN NONE;
  };
  IF $s.media != NONE {
    UPDATE $story SET mediaFile = type::record('storyFile', $s.media.key) RETURN NONE;
    -- Bunny shows the story's picture for its file (video-bundle-rethink part A): recorded as
    -- the result writer would, so the story can be approved.
    IF $s.image != NONE {
      UPDATE type::record('storyFile', $s.media.key)
        SET thumbnailOf = type::record('storyFile', $s.image.key) RETURN NONE;
    };
  };
  -- R6: each step is a status entry; the database checks it and moves story.currentStatus.
  FOR $step IN $s.steps {
    CREATE storyStatusLog CONTENT {
      story: $story, action: $step.action, actor: $step.actor, at: $step.at,
      by: IF $step.actor = 'moderator' { type::record('user', $moderator) },
      -- EM-1: the moderator's made-up email; the person's "sent" entries what they were sent with
      -- (block list: made up, example.com and 192.0.2.0/24 only).
      staffEmail: IF $step.actor = 'moderator' { $staffEmail },
      senderEmail: IF $step.action = 'sent' AND $step.actor = 'person' { $s.sender.email },
      senderIp: IF $step.action = 'sent' AND $step.actor = 'person' { $s.sender.ip },
      comment: $step.comment,
      publishedAt: IF $step.action = 'approved' { $s.publishedAt }
    } RETURN NONE;
  };
  -- A submit writes the file's check; dev-seed's rows already hold what it would find, so the
  -- check is answered here and the 18:00 resend never sends it (an audio clip would otherwise
  -- become a picture video at Bunny).
  IF $s.media != NONE {
    UPDATE mediaJob SET doneAt = time::now(), outcome = 'applied'
      WHERE file = type::record('storyFile', $s.media.key) AND doneAt = NONE RETURN NONE;
  };
};

COMMIT TRANSACTION;
`;

const REHEARSED = 'dev-seed: rehearsed';
/** The whole reset, undone at its end: an error before that end is one the reset would meet. */
const REHEARSAL_SQL = RESET_SQL.replace(
  'COMMIT TRANSACTION;',
  `THROW '${REHEARSED}';\nCANCEL TRANSACTION;`,
);

/** What the database holds after a reset: counted, not assumed. */
export const SUMMARY_SQL = /* surql */ `
SELECT status, count() AS stories FROM
  (SELECT ${STORY_STATUS} AS status FROM story) GROUP BY status;
RETURN {
  publicStories: count(SELECT id FROM story WHERE ${isPublished()}),
  files: count(SELECT id FROM storyFile WHERE string::starts_with(<string> record::id(story), 'seed_')),
  statusEntries: count(SELECT id FROM storyStatusLog),
  themes: count(SELECT id FROM theme),
  testStories: count(SELECT id FROM ratingTestStory),
  aiConfigs: count(SELECT id FROM ratingConfig),
  fixturePeople: count(SELECT id FROM user WHERE string::starts_with(<string> record::id(id), 'seed_'))
};
`;

export interface SeedSummary {
  byStatus: Record<string, number>;
  publicStories: number;
  files: number;
  statusEntries: number;
  themes: number;
  testStories: number;
  aiConfigs: number;
  fixturePeople: number;
}

/**
 * A database error's message without the values it quotes: what it found (`Found <value> for field …`),
 * and anything from the first quotation mark to the last. The private files' words and numbers would
 * be in them, and this is logged. An apostrophe inside a word (`Couldn't`) starts no quotation.
 */
const withoutValues = (message: string) =>
  message
    .replace(/Found .* for field/s, 'Found … for field')
    .replace(/(?<!\w)['"].*['"]/s, '…');

/** Runs a query and throws the root cause of the first failed statement, without its values. */
async function runQuery(
  db: SurrealQueryable,
  sql: string,
  vars?: Record<string, unknown>,
): Promise<unknown[]> {
  const responses = await db
    .query(sql, vars)
    .json()
    .responses()
    .catch((err: unknown) => {
      throw new Error(withoutValues(String((err as Error)?.message ?? err)));
    });
  const errors = responses.flatMap((r) =>
    r.success ? [] : [String(r.error?.message ?? r.error)],
  );
  if (errors.length > 0) {
    // In a failed transaction every other statement says "not executed"; report the cause.
    const cause = errors.find(
      (e) => !e.includes('not executed due to a failed transaction'),
    );
    throw new Error(withoutValues(cause ?? errors[0]));
  }
  return responses.map((r) => (r.success ? r.result : undefined));
}

/**
 * Refuses what the database would refuse in a reset, and changes nothing: the private files must
 * fit this database too (the Sharing Principles version they name, for one).
 */
export async function rehearse(
  db: SurrealQueryable,
  vars: SeedVars,
): Promise<void> {
  const message = await runQuery(
    db,
    REHEARSAL_SQL,
    vars as unknown as Record<string, unknown>,
  ).then(
    () => 'the rehearsal had no end',
    (err: Error) => err.message,
  );
  if (!message.includes(REHEARSED)) throw new RefusedError(message);
}

/** Resets the database to the dataset, then counts what's there. */
export async function reset(
  db: SurrealQueryable,
  vars: SeedVars,
): Promise<SeedSummary> {
  await runQuery(db, RESET_SQL, vars as unknown as Record<string, unknown>);
  const [byStatus, totals] = await runQuery(db, SUMMARY_SQL);
  return {
    byStatus: Object.fromEntries(
      (byStatus as { status: string; stories: number }[]).map((r) => [
        r.status,
        r.stories,
      ]),
    ),
    ...(totals as Omit<SeedSummary, 'byStatus'>),
  };
}
