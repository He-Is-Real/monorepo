-- schema-07-ai-check.surql: the AI check's configurations, its ratings and its test stories.
-- Part of the declarative schema: every schema-NN-*.surql file, applied in name order in one
-- transaction (see schema-01-system.surql).
--
-- Only api-admin and workflow read anything here. A rating is an internal note: no person, no public
-- page and no "Download my data" ever holds one. The prompt, the areas and the test stories' words
-- are private, and this repository is public: none of them goes in a comment, a test or a data script.
-- No service reads a table through $auth.id (SURREALDB-NOTES.md, "Permissions and sessions").

-- ---------------------------------------------------------------- ratingConfig
-- What the AI is told: one row per saved configuration, and one per draft an Admin has tested.
-- version: one more each save; NONE = a tested draft, which is never live. A row never changes, because
-- each rating points at the one it was made with; only a system user (dev-seed's reset) removes one.
DEFINE TABLE OVERWRITE ratingConfig SCHEMAFULL PERMISSIONS      -- id = ratingConfig:<ulid>
  FOR select WHERE $auth IN [service:api_admin, service:workflow],
  FOR create WHERE $auth = service:api_admin,
  FOR update, delete NONE;
DEFINE FIELD OVERWRITE version      ON ratingConfig TYPE option<int> ASSERT $value = NONE OR $value >= 1;
DEFINE FIELD OVERWRITE systemPrompt ON ratingConfig TYPE string;
-- An area is one thing the AI scores. Its key names its score in storyRating.areaScores. Items keep keys
-- the schema doesn't define, so the three are checked here (SURREALDB-NOTES.md, "Fields and values").
DEFINE FIELD OVERWRITE areas        ON ratingConfig TYPE array<object>
  ASSERT $value.all(|$a| array::sort(object::keys($a)) = ['guidance', 'key', 'title']);
DEFINE FIELD OVERWRITE areas.*.key      ON ratingConfig TYPE string;
DEFINE FIELD OVERWRITE areas.*.title    ON ratingConfig TYPE string;
DEFINE FIELD OVERWRITE areas.*.guidance ON ratingConfig TYPE string;
DEFINE FIELD OVERWRITE model        ON ratingConfig TYPE string;                       -- a pinned release
DEFINE FIELD OVERWRITE principles   ON ratingConfig TYPE record<sharingPrinciples>;    -- written against
DEFINE FIELD OVERWRITE savedBy      ON ratingConfig TYPE record<user>;
DEFINE FIELD OVERWRITE at           ON ratingConfig TYPE datetime VALUE $before OR time::now() READONLY;

-- Two Admins saving at once can't both take a number. NONE isn't held to one: any number of drafts.
DEFINE INDEX OVERWRITE ratingConfig_version ON ratingConfig FIELDS version UNIQUE;

-- ---------------------------------------------------------------- storyRating
-- One row per rating or failed attempt, of a story or of a test story; the newest is the one shown.
-- workflow can't read a row back, so its create returns nothing even when it is stored.
DEFINE TABLE OVERWRITE storyRating SCHEMAFULL PERMISSIONS       -- id = storyRating:<ulid>
  FOR select WHERE $auth = service:api_admin,
  FOR create WHERE $auth = service:workflow,
  FOR update, delete NONE;                            -- a story's go with it (story_erasure_cascade)
DEFINE FIELD OVERWRITE story      ON storyRating TYPE record<story | ratingTestStory>;
DEFINE FIELD OVERWRITE file       ON storyRating TYPE option<record<storyFile>>;  -- the transcript read
DEFINE FIELD OVERWRITE config     ON storyRating TYPE record<ratingConfig>;
DEFINE FIELD OVERWRITE main       ON storyRating TYPE option<int>                 -- the lowest area
  ASSERT $value = NONE OR fn::rating::score($value);
DEFINE FIELD OVERWRITE areaScores ON storyRating TYPE option<object> FLEXIBLE     -- area key -> score
  ASSERT $value = NONE OR object::values($value).all(|$v| fn::rating::score($v));
DEFINE FIELD OVERWRITE error      ON storyRating TYPE option<string>;             -- set when it failed
DEFINE FIELD OVERWRITE at         ON storyRating TYPE datetime VALUE $before OR time::now() READONLY;
DEFINE FIELD OVERWRITE tookMs     ON storyRating TYPE int;
DEFINE INDEX OVERWRITE storyRating_story ON storyRating FIELDS story, at;   -- its runs; its deletion
DEFINE FUNCTION OVERWRITE fn::rating::score($v: any) {
  RETURN type::is_int($v) AND $v >= 0 AND $v <= 100;
};
-- No rating of a story or a test story that is gone. A story's rating also links its person: none for an
-- erased one, and one racing an erasure or a delete loses at commit. A test story has no person.
DEFINE EVENT OVERWRITE storyRating_fence ON storyRating
  WHEN $event != 'DELETE'
  THEN {
    IF !record::exists($after.story) { THROW 'a rating needs an existing story' };
    IF type::is_record($after.story, 'story') {
      fn::person::live((SELECT VALUE submitter FROM ONLY $after.story));
    };
  };

-- ---------------------------------------------------------------- ratingTestStory
-- A story the AI check is tested on, with the rating we expect of it. Not a story: it has no owner,
-- status or page. The shared fields have story's names and types (transcript: storyFile's), so the AI
-- check reads both alike. Only a system user adds, removes or rewrites one (dev-seed's reset); api-admin
-- changes what we expect of it, naming who did, and nothing else (ratingTestStory_save).
DEFINE TABLE OVERWRITE ratingTestStory SCHEMAFULL PERMISSIONS
  FOR select WHERE $auth IN [service:api_admin, service:workflow],
  FOR update WHERE $auth = service:api_admin,
  FOR create, delete NONE;
DEFINE FIELD OVERWRITE title         ON ratingTestStory TYPE string
  ASSERT string::len($value) > 0 AND string::len($value) <= 140;
DEFINE FIELD OVERWRITE body          ON ratingTestStory TYPE option<string>
  ASSERT $value = NONE OR string::len($value) <= 50000;
DEFINE FIELD OVERWRITE primaryFormat ON ratingTestStory TYPE string ASSERT $value IN ['video', 'audio', 'written'];
DEFINE FIELD OVERWRITE themeRefs     ON ratingTestStory TYPE array<record<theme>> DEFAULT [];
DEFINE FIELD OVERWRITE transcript    ON ratingTestStory TYPE option<array<object>>
  ASSERT $value = NONE OR fn::transcript::valid($value);
DEFINE FIELD OVERWRITE transcript.*.startMs ON ratingTestStory TYPE int;
DEFINE FIELD OVERWRITE transcript.*.text    ON ratingTestStory TYPE string;
-- The lowest and highest main rating we expect: compared with, never a limit on what the AI may score.
DEFINE FIELD OVERWRITE expected      ON ratingTestStory TYPE object
  ASSERT fn::rating::score($value.min) AND fn::rating::score($value.max) AND $value.min <= $value.max;
DEFINE FIELD OVERWRITE expected.min  ON ratingTestStory TYPE int;
DEFINE FIELD OVERWRITE expected.max  ON ratingTestStory TYPE int;
-- Why, in plain words, for a person to read. Never sent to the AI: it gives the answer away.
DEFINE FIELD OVERWRITE expectedNote  ON ratingTestStory TYPE string ASSERT string::len(string::trim($value)) > 0;
DEFINE FIELD OVERWRITE heldBack      ON ratingTestStory TYPE bool;            -- kept for the final check
DEFINE FIELD OVERWRITE version       ON ratingTestStory TYPE int VALUE IF $before = NONE { 1 } ELSE { $before + 1 };   -- the version for If-Match
-- Who last saved it on the site, and when: both NONE until somebody does.
DEFINE FIELD OVERWRITE changedBy     ON ratingTestStory TYPE option<record<user>>;
DEFINE FIELD OVERWRITE changedAt     ON ratingTestStory TYPE option<datetime>
  VALUE IF changedBy = NONE { NONE } ELSE { time::now() };
-- Compares everything but the fields a save may change, so a field added later is covered too.
DEFINE EVENT OVERWRITE ratingTestStory_save ON ratingTestStory
  WHEN $event = 'UPDATE' AND $auth != NONE
  THEN {
    LET $saved = ['expected', 'expectedNote', 'version', 'changedBy', 'changedAt'];
    IF object::remove($before, $saved) != object::remove($after, $saved) {
      THROW 'only a test story’s range and note can be changed';
    };
    -- $input is what this save sent: a row saved before keeps its changedBy, which names nobody now.
    IF $after.changedBy = NONE OR $input.changedBy != $after.changedBy {
      THROW 'a test story’s save names who made it (changedBy)'
    };
    IF !record::exists($after.changedBy) { THROW 'a test story’s changedBy is an existing user' };
  };
