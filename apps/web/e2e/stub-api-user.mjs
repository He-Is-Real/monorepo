// A stand-in api-user for the e2e tests, as the browser calls it from web's origin, with
// CORS like the real service (libs/http's corsOptions: web's origins only, no credentials, the
// preflight for Authorization). contract.e2e.ts checks every answer against
// libs/contracts/openapi/api-user.yaml.
//
// - `GET /v1/account`, the signed-in header's account bootstrap (plan 4e): where the session stands
//   with the terms of use, the testimony consent and the sharing principles (`AgreementState`). By
//   default on the latest terms (sessions starting `unaccepted` are new accounts that haven't
//   agreed yet) and without a testimony consent; a session's seed sets any of them (`terms`,
//   `testimony`, `principles`: a version, or null). A session seeded with a testimony consent is on
//   the latest sharing principles unless it says otherwise: the two are asked for together (SP1).
// - `POST /v1/account/agreements/{agreement}` (plan 4e): the version the page showed, accepted only
//   if it's the latest (legal-fixtures.mjs, which stub-api.mjs serves too), else 409
//   `agreement_version_changed`. A seed's `staleOnce` lists texts whose next agreement (or the
//   submission's sharing box) answers that 409 once, as if a newer version had just been saved;
//   `sharingLatest` makes the sharing box accepted only at that version.
//   `POST /__e2e/sessions/<id>/agreements` moves a session's versions after its page loaded, and
//   `GET /__e2e/sessions/<id>/agreed` reads back what the page sent.
// - `POST /v1/error-reports`: the browser's crash and no-answer reports, no sign-in;
//   `GET /__e2e/error-reports` reads back every one received.
// - The submit flow (M2 plan PR 4): the account, limits, themes, the person's stories, and
//   create, edit and submit, per test session (see the section below).
// - Video and audio (M2 plan PR 7): `POST /v1/stories/{id}/upload-url` (RequestUpload, with the
//   real service's checks and one video per draft) and a minimal TUS server at `/tusupload`
//   standing in for Bunny Stream: creation (`POST`, the signed headers checked), `HEAD` and
//   `PATCH`, dropping an unfinished upload once the link it began with ends, as Bunny does. A test
//   can make the next PATCHes fail or hold them, or move the session's clock on (`POST /__e2e/sessions/<id>/tus`)
//   and read what arrived, bytes included (`GET /__e2e/sessions/<id>/uploads`); submit needs the file to have
//   arrived, as api-user asks Bunny. `POST /__e2e/sessions/<id>/settings` changes a session's
//   settings after its page loaded.
// - Pictures (M2 plan PR 10): `format: image` on the same route (a written story's image, an
//   audio story's picture, a video's own thumbnail) puts the picture on the draft at a path the
//   stub picks, `stories/<id>/<random>.webp`, and answers a presigned PUT to `/__s3/<path>`,
//   standing in for Bunny's S3 endpoint: it checks the signature, the type, the exact size and
//   one use (412), keeps the bytes, and serves them back (GET) as the draft's signed image link.
//   `GET /__e2e/sessions/<id>/uploads` reads them back (base64), so a test can check what left
//   the browser. `PATCH` takes `image: null` (remove). As api-user, a
//   picture's request names the picture it replaces (`expectedImage`; `409 image_changed` if the
//   story has another), and `GET` of one story says whether its picture's file arrived.
// - The profile (M2 plan PR 8; Edit and Delete, M3): `POST /v1/stories/{id}/edit` and
//   `DELETE /v1/stories/{id}`, with api-user's status rules. A seeded story may carry its `status`
//   (editing by default: a draft, unless it has a `submittedAt`), `submittedAt`, `slug`, moderator's
//   `rejectionFeedback` and its `socialMediaSharingConsent` (plan 4e: recorded with the submission,
//   from submit's optional body, in the same idempotent command; never withdrawn). A seeded video
//   or audio story has its `videoId`, `uploaded: true` if its file arrived, and `processing:
//   'ready'` once Bunny has processed it: then `GET` of that one story signs the owner's preview
//   (M3 plan PR 2), with its seeded `transcript`, if any. Erasure (PR 11):
//   `DELETE /v1/account` erases the session: its token gets 401 afterwards.
//   The database's "agree first" (plan 4e) applies to story writes, uploads and hearts: 403
//   `terms_agreement_required` / `testimony_consent_required`.
// - Download my data (M2 plan PR 12): `GET /v1/account/export`, the session's own stories,
//   agreements and hearts in api-user's shape (a session starting `export-fails` gets 503).
// - Hearts (M2): `PUT`/`DELETE /v1/account/favourites/{storyId}` and `GET /v1/account/favourites`
//   (a page of cards, or `?storyId=…` for "which of these are hearted"). Cards come from the
//   stub api-public-read (STUB_PUBLIC_URL, `/__test/cards`), as the real one reads the
//   published stories, so a story hidden there leaves the list too.
// - api-admin's legal texts (plan 4e), on the same port for the stub (web's API_ADMIN_URL points
//   here; the real ones are two services): `GET /v1/admin/legal-documents/{document}/versions` and
//   `POST …/versions` (`{ version, content }`), Admin and above only (sessions starting `admin` are
//   Admins; everyone else 403). Each text starts with legal-fixtures.mjs's versions; a save is
//   checked like the real one (409 `document_changed` unless `version` is the next number) and
//   kept per session.
// - api-admin's submission limits: `GET`/`PUT /v1/admin/submission-settings`, Admins
//   only, kept per session from data 0001's values; a save is checked like the real one (bounds,
//   minimum ≤ maximum, 428 without If-Match, 412 unless it's the version read).
// - api-admin's themes (themes plan v3): `GET`/`PUT /v1/admin/themes`, Admins only, kept per
//   session from a small catalogue (Topics, Feelings, Journeys and Other, with story counts); a
//   save of the whole picture is checked like the real one (Other kept, names tidied, no
//   duplicates ignoring case, 428 without If-Match, 412 unless it's the version read).
// - api-admin's moderation read side: `GET /v1/moderation/stories` (the moderators'
//   list: `state`, default pending; a title search `q`, `format`s (any) and `theme`s (all);
//   `sort` oldest, newest, changed or rating; pages of 20, or `limit`; a cursor it gave out for that
//   sort; the counts per state and format; drafts Admins only) and `GET /v1/moderation/stories/{id}` (any state; a draft
//   Admins only), the same fixed stories for every session as its decisions left them,
//   Moderators and up only (sessions starting `moderator` are Moderators, `admin` Admins;
//   everyone else 403 `role_required`). Its player and picture
//   links point at the stub api-public-read's stand-in player and pictures.
// - api-admin's AI check of a story, with `POST /v1/moderation/stories/{id}/ai-check`, and whether it
//   is on, `GET /v1/admin/ai-check`: see stub-ai-check.mjs.
// - api-admin's decisions (M3 plan PR 6): `POST /v1/moderation/stories/{id}/{approve,
//   request-changes,reject,hide,show,return-to-queue}`, per session, with the real one's checks:
//   `If-Match` the story's `reviewTag` (428 / 412), a note of 1–2000 characters, the step allowed
//   from the story's state (409 `wrong_status`), `approveAnyway`
//   Admins only. An Admin's `DELETE /v1/moderation/stories/{id}` (Moderators 403) takes the
//   story out of that session (no `If-Match`). A story sent back or
//   rejected is no longer found. Fixed refusals: `mod_raced` was just decided by another
//   moderator (409 `already_decided`), `mod_cooldown`'s video was uploaded recently (409
//   `media_recently_uploaded` unless an Admin approves anyway), `mod_processing`'s audio is still being
//   processed (409 `media_still_processing` unless an Admin approves anyway). In a session named
//   `…transcript-wait…` or `…no-transcript…` every approval and Show again is refused for the
//   transcript (409 `transcript_not_ready`, `transcript_unavailable`) unless an Admin goes anyway;
//   in a `…no-transcript…` session the list's `mod_video` row also says
//   `mediaProblem: transcript_unavailable` (TC22 B).
//   Besides the queue,
//   `mod_published` is on the site and `mod_taken_down` was hidden by a moderator. Two rows say
//   "a problem on our side" (Part 1a, `mediaProblem: ours`): the waiting `mod_processing` and
//   `mod_hidden_by_site`, which the site took off itself; one waiting story was sent back
//   automatically once (a `fileUnusable` entry in its history).
// - api-admin's staff list (M3 plan PR 4): `GET /v1/admin/staff`, `PUT`/`DELETE
//   /v1/admin/staff/{email}`, Moderators read and only Admins change, kept per session from two baseline admins and a
//   Moderator; checked like the real one (@heisreal.today only, the two roles, never the last
//   Admin: 409 `last_admin`; an email starting `nobody` has no account, so adding it is 400). A
//   session starting `admin-clerk-down` gets 502 `clerk_unavailable`.
// - api-admin's block list: `GET /v1/admin/block-list`, `PUT`/`PATCH`/`DELETE
//   /v1/admin/block-list/{emails|ips}/{value}`, Admins only, kept per session from one blocked
//   email; values checked and stored like the real one, adding answers 201 when new and 200 when
//   already listed; a session starting `admin-<n>-blocks-` has n more of each. An Admin's
//   moderation view of
//   `mod_video` carries a sender IP address and email (`senderIp`, `senderEmail`), and of
//   `mod_written` only an email, already blocked; each says whether the session's
//   block list holds it. Everyone else's are null. A moderator's status entries name the staff
//   member (`staffEmail`): the session's own on its decisions.
//
// - api-admin's AI check page (`/v1/admin/rating…`): stub-ai-admin.mjs.
//
// It accepts only the fixtures' token (account-control.tsx): `e2e.<payload>.fixture`, whose payload
// is the fixture person (`sub`) and an optional session a test picks (localStorage
// `e2e-session`); anything else is 401.
// Hearts are kept per token, so tests running in parallel never see each other's.
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { LATEST, LEGAL_VERSIONS } from './legal-fixtures.mjs';
import {
  adminAiCheckOf,
  adminAiSwitchOf,
  aiAdmin,
  hasAiAdmin,
} from './stub-ai-admin.mjs';
import {
  aiCheckOf,
  aiCheckRow,
  aiSwitchOf,
  checkAgain,
} from './stub-ai-check.mjs';

const port = Number(process.env.STUB_USER_PORT ?? 4313);
const publicUrl = process.env.STUB_PUBLIC_URL ?? 'http://127.0.0.1:4310';
const origins = (process.env.STUB_USER_ORIGINS ?? '')
  .split(',')
  .filter(Boolean);
const SESSION = /^Bearer e2e\.([A-Za-z0-9_-]{1,200})\.fixture$/;
/** The fixture person, or another one a test signs in (localStorage `e2e-person`). */
const FIXTURE_PERSON = /^user_e2e[a-z0-9]{1,32}$/;
/** Whose fixture token it is (one `sessionOf` accepts), as Clerk's user id. */
const personOf = (authorization) =>
  JSON.parse(
    Buffer.from(SESSION.exec(authorization)[1], 'base64url').toString('utf8'),
  ).sub;
/** The fixture token's session ('' for none), or null if it isn't the fixture person's. */
function sessionOf(authorization) {
  const match = SESSION.exec(authorization ?? '');
  if (!match) return null;
  try {
    const { sub, session } = JSON.parse(
      Buffer.from(match[1], 'base64url').toString('utf8'),
    );
    if (!FIXTURE_PERSON.test(sub)) return null;
    return typeof session === 'string' && /^[a-z0-9-]{0,64}$/.test(session)
      ? session
      : null;
  } catch {
    return null;
  }
}
const ACCOUNT = {
  id: 'e2efixture',
  version: null,
  role: 'User',
  createdAt: '2026-10-25T12:00:00.000Z',
};
const ID = /^[A-Za-z0-9_]{1,64}$/;

/** Hearts per session token: story id → when (a counter, newest highest). */
const hearts = new Map();
let clock = 0;

/** Sessions whose account was erased (`DELETE /v1/account`): 401 after. */
const erased = new Set();

const send = (res, status, body) => {
  res.writeHead(status, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
};

const readBytes = (req) =>
  new Promise((done, fail) => {
    const chunks = [];
    req.on('error', fail);
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => done(Buffer.concat(chunks)));
  });

// --- api-admin: the legal texts and sharing principles (plan 4e) ------------------------------
/** Session → text → versions, oldest first (index = number), from legal-fixtures.mjs. */
const adminState = new Map();
const versionsFor = (session, document) => {
  if (!adminState.has(session)) adminState.set(session, new Map());
  const docs = adminState.get(session);
  if (!docs.has(document))
    docs.set(
      document,
      LEGAL_VERSIONS[document].map((v) => ({ ...v })),
    );
  return docs.get(document);
};
/** `AdminLegalDocumentVersionList`. */
const listOf = (document, versions) => {
  const latest = versions.length - 1;
  return {
    document,
    latest: { version: latest, ...versions[latest] },
    data: versions
      .map((v, version) => ({ version, releaseDate: v.releaseDate }))
      .reverse(),
  };
};
const invalid = (res, pointer, code, message = code) => {
  res.writeHead(400, {
    'content-type': 'application/problem+json',
    'cache-control': 'no-store',
  });
  res.end(
    JSON.stringify({
      type: 'about:blank',
      title: 'Validation failed',
      status: 400,
      code: 'validation_failed',
      errors: [{ pointer, code, message }],
    }),
  );
};

/** `POST …/versions` (PublishLegalVersion), checked like api-admin. */
async function publishDocument(req, res, session, document) {
  const body = await readJson(req);
  const content =
    typeof body?.content === 'string'
      ? body.content.replace(/\r\n?/g, '\n')
      : '';
  if (
    !body ||
    Object.keys(body).some((k) => k !== 'version' && k !== 'content') ||
    !Number.isInteger(body.version) ||
    body.version < 0
  )
    return invalid(res, '/version', 'invalid_version');
  if (!content || content.length > 100000)
    return invalid(res, '/content', 'invalid_content');
  const versions = versionsFor(session, document);
  // Another admin saved that number meanwhile (or it isn't the next one): nothing is written.
  if (body.version !== versions.length)
    return problem(res, 409, 'Conflict', 'document_changed');
  const releaseDate = new Date().toISOString();
  versions.push({ content, releaseDate });
  res.setHeader(
    'location',
    `/v1/admin/legal-documents/${document}/versions/${body.version}`,
  );
  return send(res, 201, { version: body.version, releaseDate });
}

// --- api-admin: the submission limits ---------------------------------------
const MIB = 1_048_576;
/** As api-admin's BOUNDS. */
const SETTING_BOUNDS = {
  storyTextMin: { min: 1, max: 50_000 },
  storyTextMax: { min: 1, max: 50_000 },
  themesMin: { min: 0, max: 20 },
  themesMax: { min: 0, max: 20 },
  openDraftsMax: { min: 1, max: 1000 },
  submissionsPer7Days: { min: 1, max: 1000 },
  uploadRequestsPerHour: { min: 1, max: 10_000 },
  uploadsPer7Days: { min: 1, max: 1000 },
  videoMaxBytes: { min: MIB, max: 10 * 1024 * MIB },
  audioMaxBytes: { min: MIB, max: 2 * 1024 * MIB },
  mediaMaxSeconds: { min: 60, max: 10_800 },
  imageMaxBytes: { min: 200 * 1024, max: 7_080_000 },
  imageMaxUploadSeconds: { min: 600, max: 35_400 },
  audioMaxUploadSeconds: { min: 600, max: 35_400 },
  videoMaxUploadSeconds: { min: 600, max: 35_400 },
  rejectedRetentionDays: { min: 7, max: 3650 },
  editingRetentionDays: { min: 7, max: 3650 },
};
/** Session → `{ version, changedBy, settings }`, starting from data 0001's values. */
const settingsState = new Map();
const settingsFor = (session) => {
  if (!settingsState.has(session))
    settingsState.set(session, {
      version: 1,
      changedBy: null,
      settings: {
        storyTextMin: 200,
        storyTextMax: 10_000,
        themesMin: 1,
        themesMax: 5,
        openDraftsMax: 3,
        submissionsPer7Days: 1,
        uploadRequestsPerHour: 10,
        uploadsPer7Days: 5,
        videoMaxBytes: 4096 * MIB,
        audioMaxBytes: 500 * MIB,
        mediaMaxSeconds: 900,
        imageMaxBytes: 3 * MIB,
        imageMaxUploadSeconds: 16_200,
        audioMaxUploadSeconds: 7_200,
        videoMaxUploadSeconds: 35_400,
        rejectedRetentionDays: 90,
        editingRetentionDays: 186,
      },
    });
  return settingsState.get(session);
};

/** `GET /v1/admin/submission-settings`: a strong ETag from the version, as api-admin. */
function sendSettings(req, res, session) {
  const s = settingsFor(session);
  const etag = `"${s.version}"`;
  const headers = { etag, 'cache-control': 'private, no-store' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, 'content-type': 'application/json' });
  return res.end(
    JSON.stringify({
      version: s.version,
      updatedAt: '2026-10-30T12:00:00.000Z',
      changedBy: s.changedBy,
      settings: s.settings,
      bounds: SETTING_BOUNDS,
    }),
  );
}

/** `PUT /v1/admin/submission-settings` (UpdateSubmissionSettings), checked like api-admin. */
async function saveSettings(req, res, session) {
  const s = settingsFor(session);
  const ifMatch = req.headers['if-match'];
  if (!ifMatch)
    return problem(res, 428, 'Precondition required', 'if_match_required');
  const body = (await readJson(req)) ?? {};
  for (const [field, { min, max }] of Object.entries(SETTING_BOUNDS)) {
    const v = body[field];
    if (!Number.isInteger(v) || v < min || v > max)
      return invalid(res, `/${field}`, 'out_of_range');
  }
  if (body.storyTextMin > body.storyTextMax)
    return invalid(res, '/storyTextMin', 'min_over_max');
  if (body.themesMin > body.themesMax)
    return invalid(res, '/themesMin', 'min_over_max');
  // As api-admin: the largest picture file within the picture time at 200 bytes a second.
  if (body.imageMaxUploadSeconds * 200 < body.imageMaxBytes)
    return invalid(res, '/imageMaxUploadSeconds', 'too_short_for_picture');
  // Another admin saved meanwhile.
  if (ifMatch !== `"${s.version}"`)
    return problem(res, 412, 'Precondition failed', 'stale_version');
  s.version += 1;
  s.changedBy = 'e2efixture';
  s.settings = Object.fromEntries(
    Object.keys(SETTING_BOUNDS).map((f) => [f, body[f]]),
  );
  res.setHeader('etag', `"${s.version}"`);
  return send(res, 200, { id: 'current', version: s.version });
}

// --- api-admin: the themes (themes plan v3) ----------------------------------------------------
/** Each session's categories and themes, as GET /v1/admin/themes sends them, and the version. */
const adminThemes = new Map();
const adminThemesFor = (session) => {
  if (!adminThemes.has(session)) {
    const t = (id, name, highlighted, storyCount = 0) => ({
      id,
      name,
      highlighted,
      storyCount,
    });
    adminThemes.set(session, {
      version: 3,
      categories: [
        {
          id: 'c_feelings',
          name: 'Feelings',
          themes: [
            t('t_grief', 'Grief', false, 2),
            t('t_hope', 'Hope', true, 5),
          ],
        },
        {
          id: 'c_journeys',
          name: 'Journeys',
          themes: [
            t('t_coming', 'Coming to faith', false),
            t('t_doubt', 'Doubt', false, 4),
          ],
        },
        {
          id: 'c_topics',
          name: 'Topics',
          themes: [
            t('t_healing', 'Healing', true, 7),
            t('t_loss', 'Loss', true, 3),
            t('t_work', 'Work', false),
          ],
        },
        { id: 'other', name: 'Other', themes: [] },
      ],
    });
  }
  return adminThemes.get(session);
};
const tidy = (name) => {
  const spaced = name.trim().replace(/\s+/gu, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
const byName = (a, b) =>
  a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });

/** `GET /v1/admin/themes`: categories A–Z with Other last, themes A–Z. */
function sendAdminThemes(res, session) {
  const { version, categories } = adminThemesFor(session);
  res.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'private, no-store',
    etag: `"${version}"`,
  });
  res.end(
    JSON.stringify({
      version,
      categories: [...categories]
        .sort(
          (a, b) =>
            Number(a.id === 'other') - Number(b.id === 'other') || byName(a, b),
        )
        .map((c) => ({ ...c, themes: [...c.themes].sort(byName) })),
    }),
  );
}

/**
 * `PUT /v1/admin/themes` (SaveThemes): the whole picture at the version read, checked like
 * api-admin (Other kept and unrenamed, names tidied, no duplicates ignoring case), then kept.
 */
async function saveAdminThemes(req, res, session) {
  const state = adminThemesFor(session);
  const ifMatch = req.headers['if-match'];
  if (!ifMatch)
    return problem(res, 428, 'Precondition required', 'if_match_required');
  const body = await readJson(req);
  if (!Array.isArray(body?.categories))
    return invalid(res, '/categories', 'required', 'A list of categories.');
  const counts = new Map(
    state.categories.flatMap((c) => c.themes.map((t) => [t.id, t.storyCount])),
  );
  const names = { c: new Set(), t: new Set() };
  let next = 0;
  const fresh = (id) =>
    id.startsWith('new-') ? `n${++next}_${Date.now()}` : id;
  const categories = [];
  for (const [ci, c] of body.categories.entries()) {
    const name = tidy(String(c.name ?? ''));
    if (!name || [...name].length > 40)
      return invalid(
        res,
        `/categories/${ci}/name`,
        'length',
        'A name of 1 to 40 characters.',
      );
    const key = name.normalize('NFC').toLowerCase();
    if (names.c.has(key))
      return invalid(
        res,
        `/categories/${ci}/name`,
        'duplicate',
        `There is already a category called “${name}”.`,
      );
    names.c.add(key);
    const themes = [];
    for (const [ti, t] of (c.themes ?? []).entries()) {
      const tname = tidy(String(t.name ?? ''));
      const tkey = tname.normalize('NFC').toLowerCase();
      if (!tname || [...tname].length > 40)
        return invalid(
          res,
          `/categories/${ci}/themes/${ti}/name`,
          'length',
          'A name of 1 to 40 characters.',
        );
      if (names.t.has(tkey))
        return invalid(
          res,
          `/categories/${ci}/themes/${ti}/name`,
          'duplicate',
          `There is already a theme called “${tname}”.`,
        );
      names.t.add(tkey);
      themes.push({
        id: fresh(t.id),
        name: tname,
        highlighted: t.highlighted === true,
        storyCount: counts.get(t.id) ?? 0,
      });
    }
    categories.push({ id: fresh(c.id), name, themes });
  }
  const other = categories.find((c) => c.id === 'other');
  if (!other)
    return invalid(
      res,
      '/categories',
      'other_required',
      'The Other category can’t be deleted.',
    );
  if (other.name !== 'Other')
    return invalid(
      res,
      '/categories',
      'other_fixed',
      'The Other category can’t be renamed.',
    );
  // Another admin saved meanwhile: refused, never merged.
  if (ifMatch !== `"${state.version}"`)
    return problem(res, 412, 'Precondition failed', 'stale_version');
  state.version += 1;
  state.categories = categories;
  res.setHeader('etag', `"${state.version}"`);
  return send(res, 200, { id: 'current', version: state.version });
}

// --- api-admin: the staff list (M3 plan PR 4) -------------------------------------------------
const STAFF_START = [
  {
    email: 'info@heisreal.today',
    role: 'Admin',
    addedBy: null,
    addedAt: '2026-11-11T09:00:00.000Z',
    baseline: true,
  },
  {
    email: 'joel@heisreal.today',
    role: 'Admin',
    addedBy: null,
    addedAt: '2026-11-11T09:00:00.000Z',
    baseline: true,
  },
  {
    email: 'mia@heisreal.today',
    role: 'Moderator',
    addedBy: 'joel@heisreal.today',
    addedAt: '2026-11-11T10:30:00.000Z',
    baseline: false,
  },
];
const staffState = new Map();
const staffFor = (session) => {
  if (!staffState.has(session))
    staffState.set(
      session,
      STAFF_START.map((m) => ({ ...m })),
    );
  return staffState.get(session);
};
const STAFF_EMAIL = /^[a-z0-9._%+-]+@heisreal\.today$/;

/** `PUT`/`DELETE /v1/admin/staff/{email}`, checked like api-admin. */
async function changeStaff(req, res, session, raw) {
  const staff = staffFor(session);
  const email = decodeURIComponent(raw).trim().toLowerCase();
  if (!STAFF_EMAIL.test(email)) return invalid(res, '/email', 'staff_email');
  let role = null;
  if (req.method === 'PUT') {
    const body = (await readJson(req)) ?? {};
    role = body.role;
    if (role !== 'Moderator' && role !== 'Admin')
      return invalid(res, '/role', 'invalid_role');
  }
  if (session.startsWith('admin-clerk-down'))
    return problem(res, 502, 'Bad gateway', 'clerk_unavailable');
  // S-7: an email starting `nobody` has no account, so adding or changing it is refused.
  if (role !== null && email.startsWith('nobody'))
    return invalid(
      res,
      '/email',
      'staff_email',
      'Ask them to create an account first, then add them.',
    );
  const i = staff.findIndex((m) => m.email === email);
  const before = i < 0 ? null : staff[i].role;
  if (
    before === 'Admin' &&
    role !== 'Admin' &&
    staff.filter((m) => m.role === 'Admin').length <= 1
  ) {
    res.writeHead(409, {
      'content-type': 'application/problem+json',
      'cache-control': 'no-store',
    });
    return res.end(
      JSON.stringify({
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        code: 'last_admin',
        detail:
          'There must always be at least one admin. Make someone else an admin first.',
      }),
    );
  }
  if (role === null) {
    if (i >= 0) staff.splice(i, 1);
    res.writeHead(204);
    return res.end();
  }
  if (i >= 0) staff[i].role = role;
  else {
    staff.push({
      email,
      role,
      addedBy: 'e2e-admin@heisreal.today',
      addedAt: new Date().toISOString(),
      baseline: false,
    });
    staff.sort((a, b) => a.email.localeCompare(b.email));
  }
  return send(res, 200, { id: email, version: null });
}

// --- api-admin: the block list ---------------------------------------------------------
const blockState = new Map();
/** `count` made-up entries, newest first: every third has no note, every tenth a long one. */
const manyBlocks = (key, count, valueOf) =>
  Array.from({ length: count }, (_, i) => ({
    [key]: valueOf(count - i),
    addedBy: 'e2e-admin@heisreal.today',
    addedAt: new Date(Date.UTC(2026, 11, 1, 12) - i * 60_000).toISOString(),
    note:
      i % 10 === 9
        ? 'Adverts in several stories. '.repeat(17).trim()
        : i % 3 === 2
          ? null
          : `Advert stories, batch ${count - i}.`,
  }));
const blocksFor = (session) => {
  if (!blockState.has(session)) {
    // The number comes before a word: after one, a random id's digits would count as it
    // (`admin-blocks-72329341-dc51-…` once asked for 72 million entries and ran out of memory).
    const many = Number(/^admin-(\d+)-blocks-/.exec(session)?.[1] ?? 0);
    blockState.set(session, {
      emails: [
        ...manyBlocks('email', many, (n) => `sender-${n}@example.com`),
        {
          email: 'spammer@example.com',
          addedBy: 'joel@heisreal.today',
          addedAt: '2026-11-11T12:00:00.000Z',
          note: 'Advert stories, 11 Nov.',
        },
      ],
      ips: manyBlocks('ip', many, (n) => `2001:db8::${n.toString(16)}`),
    });
  }
  return blockState.get(session);
};
const BLOCK_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** An IP address in the one form api-admin keeps (libs/http canonicalIp), or null. */
const blockIpOf = (raw) => {
  const ip = raw.trim();
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) === 6) return new URL(`http://[${ip}]`).hostname.slice(1, -1);
  return null;
};

/** `PUT`/`PATCH`/`DELETE /v1/admin/block-list/{emails|ips}/{value}`, checked like api-admin. */
async function changeBlocks(req, res, session, kind, raw) {
  const list = blocksFor(session)[kind];
  const text = decodeURIComponent(raw).trim();
  const value =
    kind === 'emails'
      ? BLOCK_EMAIL.test(text.toLowerCase())
        ? text.toLowerCase()
        : null
      : blockIpOf(text);
  if (value === null)
    return kind === 'emails'
      ? invalid(res, '/email', 'blocked_email', 'Enter an email address.')
      : invalid(
          res,
          '/ip',
          'blocked_ip',
          'Enter an IP address, like 203.0.113.7 or 2001:db8::1.',
        );
  const key = kind === 'emails' ? 'email' : 'ip';
  const i = list.findIndex((e) => e[key] === value);
  if (req.method === 'DELETE') {
    if (i >= 0) list.splice(i, 1);
    res.writeHead(204);
    return res.end();
  }
  // The optional note: trimmed, blank is none, at most 500 characters.
  const sent = await readBody(req);
  const given = sent ? JSON.parse(sent)?.note : undefined;
  const note = typeof given === 'string' && given.trim() ? given.trim() : null;
  if (note && [...note].length > 500)
    return invalid(
      res,
      '/note',
      'block_note',
      'Keep the note to 500 characters or fewer.',
    );
  if (req.method === 'PATCH') {
    if (i < 0) return problem(res, 404, 'Not found', 'not_found');
    list[i].note = note;
  } else if (i < 0) {
    list.unshift({
      [key]: value,
      addedBy: 'e2e-admin@heisreal.today',
      addedAt: new Date().toISOString(),
      note,
    });
    // New on the list.
    return send(res, 201, { id: value, version: null });
  }
  // Already listed (it keeps its first note), or a note change.
  return send(res, 200, { id: value, version: null });
}

// --- api-admin: moderation, the read side (M3 plan PR 1) ---------------------------------------
/** What an Admin sees each story was sent with: `mod_written`'s address is past 30 days. */
const SENDER_IP = { mod_video: '203.0.113.7' };
const SENDER_EMAIL = {
  mod_video: 'robin.test@example.com',
  mod_written: 'spammer@example.com',
};
/** What each story's owner let us share on social media (an older version than the latest). */
const SHARING_CONSENT = {
  mod_video: { version: 0, agreedAt: '2026-11-10T12:00:00.000Z' },
};
/** The staff member a session's decision names. */
const staffEmailOf = (token) =>
  roleOf(token) === 'Admin'
    ? 'e2e-admin@heisreal.today'
    : 'e2e-moderator@heisreal.today';
/** A session's role: `moderator…` Moderators, `admin…` Admins, everyone else a User. */
const roleOf = (token) =>
  token.startsWith('admin')
    ? 'Admin'
    : token.startsWith('moderator')
      ? 'Moderator'
      : 'User';
const MOD_TEXT =
  'I grew up going to church every Sunday, but it never felt like more than a habit.\n\n' +
  'Then one winter everything I relied on fell apart at once. '.repeat(12) +
  '\n\nThat was when I first prayed and meant it.';
const MOD_NOTE =
  'Thank you for sharing this. Could you say a little more about what changed that winter?';
const modHour = (n) => new Date(Date.UTC(2026, 10, 1, 9 + n, 5)).toISOString();
/**
 * The stories whose list row says `mediaProblem: ours` (Part 1a), a list-only field, not on
 * StoryModeration.
 */
const LIST_PROBLEM = new Set(['mod_processing', 'mod_hidden_by_site']);
/**
 * The waiting stories that can't be approved yet (`state=processing`), with why: approving one
 * is refused with the same code and time.
 */
const LIST_WAIT = {
  mod_cooldown: {
    code: 'media_recently_uploaded',
    availableAt: '2026-11-01T14:05:59.000Z',
  },
  mod_encoding: { code: 'media_still_processing', availableAt: null },
  mod_transcribing: { code: 'transcript_not_ready', availableAt: null },
};
/** Why a story can't be approved yet, the same on the list and on its page; else null. */
const waitFor = (s) =>
  (s.status === 'pending' && s.statusLog.length > 0 && LIST_WAIT[s.id]) || null;
/** The AI check's state: switched off, as it is everywhere, so nothing but a waiting story has one. */
const aiCheckStateOf = (s) =>
  s.status === 'pending' && s.statusLog.length > 0 ? 'off' : null;
/** The waiting stories, oldest sent first, as api-admin's StoryModeration. */
const MODERATION = [
  {
    id: 'mod_video',
    title: 'The night I stopped running',
    primaryFormat: 'video',
    bylineName: 'Sam',
    // Part 1a: its first file couldn't be used; a new one was uploaded and it was sent again.
    fileUnusable: true,
    themes: [{ id: 'healing', name: 'Healing' }],
    media: [
      {
        format: 'video',
        playbackUrl: `${publicUrl}/embed/1/3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b?token=stub&expires=4102444800`,
        thumbnailUrl: null,
        width: 1920,
        height: 1080,
        captionsUrl: null,
        durationSeconds: 184,
        processing: 'ready',
      },
    ],
    image: null,
    // Its file has been transcribed (transcript.e2e.ts, REQ-TRN-024).
    transcript: [
      [0, 'The first paragraph of a made-up transcript.'],
      [5200, 'The second paragraph, said by nobody. '.repeat(6).trim()],
      [65000, 'A paragraph after a minute, also made up. '.repeat(12).trim()],
      [120000, 'The last paragraph, two minutes in.'],
    ].map(([startMs, text]) => ({ startMs, text })),
  },
  {
    id: 'mod_written',
    title: 'A habit that became a faith',
    primaryFormat: 'written',
    bylineName: null,
    themes: [
      { id: 'doubt', name: 'Doubt' },
      { id: 'prayer', name: 'Prayer' },
    ],
    media: [],
    image: {
      url: `${publicUrl}/media/900x1200.svg`,
      width: 900,
      height: 1200,
      processing: 'ready',
    },
    // Sent back once with a note, then sent again.
    revised: true,
  },
  {
    id: 'mod_processing',
    title: 'Singing again',
    primaryFormat: 'audio',
    bylineName: 'Jo',
    themes: [],
    media: [
      {
        format: 'audio',
        playbackUrl: null,
        thumbnailUrl: null,
        width: null,
        height: null,
        captionsUrl: null,
        durationSeconds: null,
        processing: 'processing',
      },
    ],
    image: null,
  },
  {
    id: 'mod_long_title',
    title:
      'Averyveryverylongwordthatkeepsgoingwithoutanyspacesatalltoseethatitwraps',
    primaryFormat: 'written',
    bylineName: 'Alex',
    // A long theme name wraps inside its cell, even on a 320 px phone.
    themes: [
      { id: 'recovery', name: 'Recovery from addiction and alcoholism' },
    ],
    media: [],
    image: null,
  },
  // Enough more for a second page.
  ...Array.from({ length: 20 }, (_, i) => ({
    id: `mod_wait_${String(i + 5).padStart(2, '0')}`,
    title: `Waiting story ${i + 5}`,
    primaryFormat: 'written',
    bylineName: null,
    themes: [],
    media: [],
    image: null,
  })),
].map((s, i) => {
  const sent = modHour(i);
  const resent = (back) => [
    {
      action: 'sent',
      status: 'pending',
      actor: 'person',
      comment: null,
      at: modHour(-30),
    },
    back,
    {
      action: 'sent',
      status: 'pending',
      actor: 'person',
      comment: null,
      at: sent,
    },
  ];
  const statusLog = s.fileUnusable
    ? resent({
        action: 'fileUnusable',
        status: 'editing',
        actor: 'system',
        comment: null,
        unusableReason: 'unreadable',
        at: modHour(-29),
      })
    : s.revised
      ? [
          {
            action: 'sent',
            status: 'pending',
            actor: 'person',
            comment: null,
            at: modHour(-30),
          },
          {
            action: 'changesRequested',
            status: 'editing',
            actor: 'moderator',
            comment: MOD_NOTE,
            at: modHour(-28),
          },
          {
            action: 'sent',
            status: 'pending',
            actor: 'person',
            comment: null,
            at: sent,
          },
        ]
      : [
          {
            action: 'sent',
            status: 'pending',
            actor: 'person',
            comment: null,
            at: sent,
          },
        ];
  const { revised: _revised, fileUnusable, ...story } = s;
  return {
    ...story,
    version: s.revised ? 4 : 2,
    status: 'pending',
    body:
      s.primaryFormat === 'written'
        ? MOD_TEXT
        : `How ${s.title.toLowerCase()} came about`,
    transcript: s.transcript ?? null,
    submittedAt: sent,
    statusLog,
  };
});

/**
 * More stories moderators open: published (one of them the stub api-public-read's walking
 * skeleton, for the moderators' Take down on its public page), taken down and the other states the
 * list shows, and two waiting ones the decisions' tests use, sent after the rest.
 */
const MOD_EXTRA = [
  {
    id: 'dev_seed',
    title: 'Test story: walking skeleton',
    status: 'approved',
    log: [
      ['sent', 'pending', 'person', null],
      ['approved', 'approved', 'moderator', null],
    ],
  },
  {
    id: 'mod_sent_back',
    title: 'Waiting for a word',
    status: 'editing',
    themes: [{ id: 'doubt', name: 'Doubt' }],
    log: [
      ['sent', 'pending', 'person', null],
      ['changesRequested', 'editing', 'moderator', MOD_NOTE],
    ],
  },
  {
    id: 'mod_editing',
    title: 'Changing a line',
    status: 'editing',
    log: [
      ['sent', 'pending', 'person', null],
      ['editStarted', 'editing', 'person', null],
    ],
  },
  {
    id: 'mod_rejected',
    title: 'Not for this site',
    status: 'rejected',
    log: [
      ['sent', 'pending', 'person', null],
      ['rejected', 'rejected', 'moderator', 'Thank you for sharing this.'],
    ],
  },
  {
    id: 'mod_hidden_by_site',
    title: 'A video that stopped playing',
    status: 'hidden',
    log: [
      ['sent', 'pending', 'person', null],
      ['approved', 'approved', 'moderator', null],
      ['hiddenBySystem', 'hidden', 'system', null],
    ],
  },
  {
    id: 'mod_draft',
    title: 'Half written',
    status: 'editing',
    log: [],
  },
  {
    id: 'mod_published',
    title: 'Found on a Tuesday',
    status: 'approved',
    log: [
      ['sent', 'pending', 'person', null],
      ['approved', 'approved', 'moderator', null],
    ],
  },
  {
    id: 'mod_taken_down',
    title: 'The letter I never sent',
    status: 'hidden',
    log: [
      ['sent', 'pending', 'person', null],
      ['approved', 'approved', 'moderator', null],
      [
        'hiddenByModerator',
        'hidden',
        'moderator',
        'Someone named in it asked us to check it first.',
      ],
    ],
  },
  {
    id: 'mod_raced',
    title: 'Two moderators at once',
    status: 'pending',
    log: [['sent', 'pending', 'person', null]],
    late: true,
  },
  {
    id: 'mod_cooldown',
    title: 'Just uploaded',
    status: 'pending',
    primaryFormat: 'video',
    // Processed: it plays while its upload link's wait runs.
    media: MODERATION[0].media,
    log: [['sent', 'pending', 'person', null]],
    late: true,
  },
  {
    id: 'mod_encoding',
    title: 'Still arriving',
    status: 'pending',
    primaryFormat: 'video',
    themes: [{ id: 'healing', name: 'Healing' }],
    media: [
      {
        ...MODERATION[0].media[0],
        playbackUrl: null,
        width: null,
        height: null,
        durationSeconds: null,
        processing: 'processing',
      },
    ],
    log: [['sent', 'pending', 'person', null]],
    late: true,
  },
  {
    id: 'mod_transcribing',
    title: 'Nearly there',
    status: 'pending',
    primaryFormat: 'audio',
    log: [['sent', 'pending', 'person', null]],
    late: true,
  },
].map((s, n) => ({
  id: s.id,
  version: 3,
  status: s.status,
  title: s.title,
  body: s.primaryFormat ? `How ${s.title.toLowerCase()} came about` : MOD_TEXT,
  bylineName: 'Robin',
  primaryFormat: s.primaryFormat ?? 'written',
  media: s.media ?? [],
  image: null,
  transcript: null,
  themes: s.themes ?? [],
  // Each its own hours; the decisions' two waiting ones after the list's 24.
  submittedAt: s.log.length ? modHour(s.late ? 40 + n : -50 + 3 * n) : null,
  statusLog: s.log.map(([action, status, actor, comment], i) => ({
    action,
    status,
    actor,
    comment,
    at: modHour((s.late ? 40 + n : -50 + 3 * n) + i),
  })),
}));

/** The tag a decision names: the stub's stands for the story's newest entry. */
const tagOf = (story) => `${story.id}-${story.statusLog.length}`;

/** Each session's stories under moderation, as its decisions left them. */
const moderationState = new Map();
function moderationFor(token) {
  if (!moderationState.has(token)) {
    moderationState.set(
      token,
      new Map(
        [...MODERATION, ...MOD_EXTRA].map((s) => [s.id, structuredClone(s)]),
      ),
    );
  }
  return moderationState.get(token);
}
let signings = 0;
/** A story as moderators open it, or undefined (not found; a draft, unless an Admin's). */
function moderated(token, id) {
  const story = moderationFor(token).get(id);
  if (!story || (story.statusLog.length === 0 && roleOf(token) !== 'Admin'))
    return undefined;
  return {
    ...story,
    // Signed afresh on every answer, as api-admin's links are.
    media: story.media.map((m) => ({
      ...m,
      playbackUrl: m.playbackUrl && `${m.playbackUrl}&signed=${++signings}`,
    })),
    approvalWait: waitFor(story),
    aiCheck: adminAiCheckOf(token, id) ?? aiCheckOf(token, story, true),
    reviewTag: tagOf(story),
  };
}

// Joel, 2026-11-20: a rejected story can be approved, sent back or put back in
// the waiting list; any taken-down story shown again, sent back or rejected.
const DECISIONS = {
  approve: {
    from: ['pending', 'rejected'],
    action: 'approved',
    to: 'approved',
  },
  'request-changes': {
    from: ['pending', 'rejected', 'hidden'],
    action: 'changesRequested',
    to: 'editing',
    note: 'feedbackToSubmitter',
  },
  reject: {
    from: ['pending', 'hidden'],
    action: 'rejected',
    to: 'rejected',
    note: 'feedbackToSubmitter',
  },
  hide: {
    from: ['approved'],
    action: 'hiddenByModerator',
    to: 'hidden',
    note: 'reason',
  },
  show: { from: ['hidden'], action: 'shownByModerator', to: 'approved' },
  'return-to-queue': {
    from: ['rejected'],
    action: 'returnedToQueue',
    to: 'pending',
  },
};

/** `POST /v1/moderation/stories/{id}/{decision}`: as api-admin decides (M3 plan PR 6). */
async function decideStory(req, res, token, id, route) {
  const d = DECISIONS[route];
  const text = await readBody(req);
  let body;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    return invalid(res, '', 'validation_failed', 'The body is JSON');
  }
  const story = moderationFor(token).get(id);
  if (!story) return problem(res, 404, 'Not found', 'not_found');
  const ifMatch = req.headers['if-match'];
  if (!ifMatch)
    return problem(res, 428, 'Precondition required', 'if_match_required');
  let comment = null;
  if (d.note) {
    const note = body?.[d.note];
    if (typeof note !== 'string' || note.trim() === '')
      return invalid(
        res,
        `/${d.note}`,
        'validation_failed',
        'Write a note to go with this decision',
      );
    if ([...note.trim()].length > 2000)
      return invalid(
        res,
        `/${d.note}`,
        'validation_failed',
        'Keep the note to 2000 characters',
      );
    comment = note.trim();
  }
  const anyway = body?.approveAnyway === true;
  if (anyway && roleOf(token) !== 'Admin')
    return problem(res, 403, 'Forbidden', 'role_required');
  if (id === 'mod_raced' && story.status === 'pending') {
    // Another moderator decided it a moment ago.
    story.status = 'rejected';
    story.statusLog.push({
      action: 'rejected',
      status: 'rejected',
      actor: 'moderator',
      comment: 'Not this time.',
      at: new Date().toISOString(),
    });
    return problem(res, 409, 'Conflict', 'already_decided');
  }
  if (ifMatch !== `"${tagOf(story)}"`)
    return problem(res, 412, 'Precondition failed', 'stale_version');
  if (!d.from.includes(story.status))
    return problem(res, 409, 'Conflict', 'wrong_status');
  if (d.to === 'approved') {
    if (LIST_WAIT[id] && !anyway) {
      res.writeHead(409, {
        'content-type': 'application/problem+json',
        'cache-control': 'no-store',
      });
      return res.end(
        JSON.stringify({
          type: 'about:blank',
          title: 'Conflict',
          status: 409,
          code: LIST_WAIT[id].code,
          ...(LIST_WAIT[id].availableAt && {
            availableAt: LIST_WAIT[id].availableAt,
          }),
        }),
      );
    }
    if (id === 'mod_processing' && !anyway)
      return problem(res, 409, 'Conflict', 'media_still_processing');
    if (!anyway && /transcript-wait/.test(token))
      return problem(res, 409, 'Conflict', 'transcript_not_ready');
    if (!anyway && /no-transcript/.test(token))
      return problem(res, 409, 'Conflict', 'transcript_unavailable');
  }
  story.status = d.to;
  story.statusLog.push({
    action: d.action,
    status: d.to,
    actor: 'moderator',
    comment,
    staffEmail: staffEmailOf(token),
    at: new Date().toISOString(),
  });
  return sendJson(
    res,
    200,
    { id, version: story.version },
    { etag: `"${tagOf(story)}"` },
  );
}

/** `DELETE /v1/moderation/stories/{id}`: an Admin's Delete, as api-admin's. */
function deleteModerated(res, token, id) {
  if (roleOf(token) !== 'Admin')
    return problem(res, 403, 'Forbidden', 'role_required');
  const story = moderationFor(token).get(id);
  if (!story) return problem(res, 404, 'Not found', 'not_found');
  // No If-Match: the story goes whatever changed since the page was opened.
  moderationFor(token).delete(id);
  res.writeHead(204, { 'cache-control': 'no-store' });
  return res.end();
}

const LIST_STATES = [
  'pending',
  'processing',
  'editing',
  'hidden',
  'rejected',
  'draft',
  'all',
];
const DRAFT_STARTED = modHour(-60);

/**
 * When a waiting story last changed, where it isn't when it was sent: the "Recently changed" sort.
 */
const CHANGED = { mod_long_title: modHour(60), mod_written: modHour(59) };
const FORMATS = ['video', 'audio', 'written'];
const SORTS = ['oldest', 'newest', 'changed', 'rating'];

/**
 * `GET /v1/moderation/stories` (listModerationStories): one state, narrowed by a title search,
 * one format and stacked themes (as browse), sorted, in pages, with the counts.
 */
function sendList(req, res, url, token) {
  const sp = url.searchParams;
  const states = sp.getAll('state');
  const state = states[0] ?? 'pending';
  if (states.length > 1 || !LIST_STATES.includes(state))
    return invalid(res, '/state', 'validation_failed');
  // Themes stack: every one must be on the story; at most 10 different ones.
  const themes = [...new Set(sp.getAll('theme'))];
  if (
    themes.length > 10 ||
    !themes.every((id) => /^[0-9A-Za-z_]{1,40}$/.test(id))
  )
    return invalid(res, '/theme', 'validation_failed');
  const formats = sp.getAll('format');
  const format = formats[0];
  if (formats.length > 1 || (format !== undefined && !FORMATS.includes(format)))
    return invalid(res, '/format', 'validation_failed');
  const sorts = sp.getAll('sort');
  const sort = sorts[0] ?? 'oldest';
  if (sorts.length > 1 || !SORTS.includes(sort))
    return invalid(res, '/sort', 'validation_failed');
  if (sort === 'rating' && !['pending', 'processing'].includes(state))
    return invalid(res, '/sort', 'validation_failed');
  const qs = sp.getAll('q');
  const q = qs[0]?.trim();
  if (qs.length > 1 || (q !== undefined && (q === '' || [...q].length > 100)))
    return invalid(res, '/q', 'validation_failed');
  const limit = sp.get('limit') ?? '20';
  const take = Number(limit);
  if (!Number.isInteger(take) || take < 1 || take > 50)
    return invalid(res, '/limit', 'validation_failed', 'limit is 1–50');
  const admin = roleOf(token) === 'Admin';
  if (state === 'draft' && !admin)
    return problem(res, 403, 'Forbidden', 'role_required');
  const stories = [...moderationFor(token).values()];
  const stateOf = (s) =>
    s.statusLog.length === 0 ? 'draft' : waitFor(s) ? 'processing' : s.status;
  // `all`: every state's but the published ones, and an Admin's drafts only.
  const inState = (s, st) =>
    st === 'all'
      ? stateOf(s) !== 'approved' && (admin || stateOf(s) !== 'draft')
      : stateOf(s) === st;
  const searched = stories
    .filter((s) => inState(s, state))
    .filter((s) => themes.every((id) => s.themes.some((x) => x.id === id)))
    .filter((s) => !q || s.title.toLowerCase().includes(q.toLowerCase()));
  const rows = searched
    .filter((s) => !format || s.primaryFormat === format)
    .map((s) => {
      const moved = s.statusLog.at(-1);
      const sent = s.statusLog.filter((e) => e.action === 'sent').at(-1);
      const since = moved?.at ?? DRAFT_STARTED;
      return {
        id: s.id,
        state: stateOf(s),
        action: moved?.action ?? null,
        title: s.title,
        primaryFormat: s.primaryFormat,
        themes: s.themes,
        since,
        sentAt: sent?.at ?? null,
        updatedAt: CHANGED[s.id] ?? since,
        mediaProblem: LIST_PROBLEM.has(s.id)
          ? 'ours'
          : /no-transcript/.test(token) && s.id === 'mod_video'
            ? 'transcript_unavailable'
            : null,
        approvalWait: waitFor(s),
        aiCheck: aiCheckRow(token, s),
      };
    })
    .sort((a, b) => {
      const key = sort === 'changed' ? 'updatedAt' : 'since';
      const order = a[key].localeCompare(b[key]) || a.id.localeCompare(b.id);
      // Lowest rating first, unrated last, equal ones oldest first.
      if (sort === 'rating')
        return (a.aiCheck.main ?? 101) - (b.aiCheck.main ?? 101) || order;
      return sort === 'oldest' ? order : -order;
    });
  const cursor = sp.get('cursor');
  let from = 0;
  if (cursor !== null) {
    const [given, n] = Buffer.from(cursor, 'base64url')
      .toString('utf8')
      .split(':');
    from = Number(n);
    if (
      given !== sort ||
      !Number.isInteger(from) ||
      from < 1 ||
      from >= rows.length
    )
      return invalid(res, '/cursor', 'validation_failed');
  }
  const next = from + take;
  const count = (st) => stories.filter((s) => inState(s, st)).length;
  return cached(req, res, {
    data: rows.slice(from, next),
    nextCursor:
      next < rows.length
        ? Buffer.from(`${sort}:${next}`).toString('base64url')
        : null,
    counts: {
      states: {
        pending: count('pending'),
        processing: count('processing'),
        editing: count('editing'),
        hidden: count('hidden'),
        rejected: count('rejected'),
        ...(admin ? { draft: count('draft') } : {}),
        all: count('all'),
      },
      formats: Object.fromEntries(
        FORMATS.map((f) => [
          f,
          searched.filter((s) => s.primaryFormat === f).length,
        ]),
      ),
    },
  });
}

const readBody = (req) =>
  new Promise((done, fail) => {
    let text = '';
    req.on('error', fail);
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => done(text));
  });

const problem = (res, status, title, code, detail) => {
  res.writeHead(status, {
    'content-type': 'application/problem+json',
    'cache-control': 'no-store',
  });
  res.end(
    JSON.stringify({
      type: 'about:blank',
      title,
      status,
      ...(code ? { code } : {}),
      ...(detail ? { detail } : {}),
    }),
  );
};

/** A JSON answer with a weak ETag; 304 to a matching If-None-Match. */
function cached(req, res, body) {
  const text = JSON.stringify(body);
  const etag = `W/"${createHash('sha256').update(text).digest('hex').slice(0, 32)}"`;
  const headers = { etag, 'cache-control': 'private, no-store' };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, 'content-type': 'application/json' });
  return res.end(text);
}

/** The public cards now, by id (the stub api-public-read's dev port). */
async function publicCards() {
  const res = await fetch(`${publicUrl}/__test/cards`);
  const { data } = await res.json();
  return new Map(data.map((card) => [card.id, card]));
}

async function listFavourites(req, res, url, mine) {
  const p = url.searchParams;
  const known = new Set(['storyId', 'limit', 'cursor']);
  const ids = p.getAll('storyId');
  const bad = (pointer) => {
    res.writeHead(400, {
      'content-type': 'application/problem+json',
      'cache-control': 'no-store',
    });
    res.end(
      JSON.stringify({
        type: 'about:blank',
        title: 'Validation failed',
        status: 400,
        code: 'validation_failed',
        errors: [{ pointer, message: 'Invalid.' }],
      }),
    );
  };
  for (const name of p.keys()) if (!known.has(name)) return bad(`/${name}`);
  const cards = await publicCards();
  // Newest heart first, public stories only.
  const listed = [...mine.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => cards.get(id))
    .filter(Boolean);
  if (ids.length) {
    if (p.has('limit') || p.has('cursor')) return bad('/storyId');
    if (ids.length > 50 || !ids.every((id) => ID.test(id)))
      return bad('/storyId');
    const asked = new Set(ids);
    return cached(req, res, {
      data: listed.filter((c) => asked.has(c.id)),
      nextCursor: null,
    });
  }
  const limit = p.has('limit') ? Number(p.get('limit')) : 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) return bad('/limit');
  const cursor = p.get('cursor');
  const offset = cursor === null ? 0 : Number(/^o(\d{1,4})$/.exec(cursor)?.[1]);
  if (!Number.isInteger(offset)) return bad('/cursor');
  const page = listed.slice(offset, offset + limit);
  return cached(req, res, {
    data: page,
    nextCursor: offset + limit < listed.length ? `o${offset + limit}` : null,
  });
}

// --- The submit flow (M2 plan PR 4) ---------------------------------------------------------
// Per test session (the fixture token’s `session`): the person’s agreements, the limits (seedable
// settings), their stories, and CreateDraftStory / EditStory / SubmitStory, with the rules
// the real service and database apply (agreements, If-Match, Idempotency-Key, the text and theme
// limits, the content lock and the weekly limit). A test seeds its session with
// `POST /__e2e/sessions/<session>` (not part of api-user).
const WEEK_MS = 7 * 24 * 3600 * 1000;
/** An untouched draft is kept 186 days (fn::story::draft_retention, plan 4e). */
const DRAFT_RETENTION_MS = 186 * 24 * 3600 * 1000;
/** The clean-up's default times: a rejected story 90 days, a story being edited after it was sent 186. */
const DAY_MS = 24 * 3600 * 1000;
const REJECTED_RETENTION_MS = 90 * DAY_MS;
const EDITING_RETENTION_MS = 186 * DAY_MS;
/** The settings' defaults (submissionSettings); a test may seed others. */
const SETTINGS = {
  storyTextMin: 200,
  storyTextMax: 10000,
  themesMin: 1,
  themesMax: 5,
  openDraftsMax: 3,
  submissionsPer7Days: 1,
  uploadRequestsPerHour: 10,
  uploadsPer7Days: 5,
  videoMaxBytes: 4294967296,
  audioMaxBytes: 524288000,
  mediaMaxSeconds: 900,
  imageMaxBytes: 3145728,
};
/**
 * GET /v1/themes (themes plan v3): every category with themes, A–Z with Other last, themes A–Z.
 * Topics' themes are highlighted, Feelings' Hope too; Journeys has none highlighted, so it shows
 * only under "More themes". Ids are short words here (the real ones are ULIDs). A test may delete
 * a theme for its session (`POST /__e2e/sessions/<id>/delete-theme?id=`), as an admin would.
 */
const THEME_CATEGORIES = [
  {
    id: 'feelings',
    name: 'Feelings',
    themes: [
      { id: 'hope', name: 'Hope', highlighted: true },
      { id: 'loss', name: 'Loss', highlighted: false },
    ],
  },
  {
    id: 'journeys',
    name: 'Journeys',
    themes: [
      { id: 'addiction', name: 'Addiction', highlighted: false },
      { id: 'doubt', name: 'Doubt', highlighted: false },
    ],
  },
  {
    id: 'topics',
    name: 'Topics',
    themes: [
      { id: 'a', name: 'A', highlighted: true }, // one letter: still a 44 px target
      { id: 'faith', name: 'Faith', highlighted: true },
      { id: 'healing', name: 'Healing', highlighted: true },
    ],
  },
];
/** The session's themes: all of them less any its test deleted. */
const themesOf = (s) =>
  THEME_CATEGORIES.map((c) => ({
    ...c,
    themes: c.themes.filter((t) => !s.deletedThemes.has(t.id)),
  })).filter((c) => c.themes.length > 0);
const themeRef = (s, id) => {
  const t = themesOf(s)
    .flatMap((c) => c.themes)
    .find((x) => x.id === id);
  return t ? { id: t.id, name: t.name } : null;
};
/** When a stub agreement was made (the database's time in the real one). */
const AGREED_AT = '2026-10-26T12:00:00.000Z';
/** `Agreement` from a session's `{ version, agreedAt }` (or null). */
const agreementOf = (a) =>
  a ? { version: a.version, agreedAt: a.agreedAt } : null;
/** `AgreementState` (plan 4e): where the person stands with one text. */
const agreementState = (a, document) => ({
  agreed: agreementOf(a),
  latestVersion: LATEST[document],
  upToDate: !!a && a.version === LATEST[document],
});
/** A seed's agreement: a version number, `null` (never agreed) or undefined (the default). */
const seeded = (version, fallback) =>
  version === undefined
    ? fallback
    : version === null
      ? null
      : { version, agreedAt: AGREED_AT };
const termsUpToDate = (s) => s.terms?.version === LATEST['terms-of-use'];
const testimonyUpToDate = (s) =>
  s.testimony?.version === LATEST['testimony-consent'];
const principlesUpToDate = (s) =>
  s.principles?.version === LATEST['sharing-principles'];
/**
 * The database's "agree first" (plan 4e, SP1): 403 before the latest terms (and, for a story, the
 * latest testimony consent, then the latest sharing principles).
 */
const refusedForAgreements = (res, s, story = true) => {
  const code = !termsUpToDate(s)
    ? 'terms_agreement_required'
    : story && !testimonyUpToDate(s)
      ? 'testimony_consent_required'
      : story && !principlesUpToDate(s)
        ? 'sharing_principles_required'
        : null;
  if (code) shareProblem(res, 403, 'Forbidden', code);
  return code !== null;
};

/** One person per session. `seed` (POST /__e2e/sessions/…) sets the starting state. */
const sessions = new Map();
let seq = 0;
function newSession(id, seed = {}) {
  const s = {
    // Plan 4e: on the latest terms unless a test says otherwise (`terms`: a version, or null for
    // a new account; sessions starting `unaccepted` are new accounts), so other pages carry on as
    // usual; no testimony consent unless seeded (`testimony`: a version).
    terms: seeded(
      seed.terms,
      id.startsWith('unaccepted')
        ? null
        : { version: LATEST['terms-of-use'], agreedAt: AGREED_AT },
    ),
    testimony: seeded(seed.testimony, null),
    principles: seeded(
      seed.principles,
      Number.isInteger(seed.testimony)
        ? { version: LATEST['sharing-principles'], agreedAt: AGREED_AT }
        : null,
    ),
    // Texts whose next agreement (or submission's sharing box) answers 409
    // `agreement_version_changed` once, as if a newer version had just been saved.
    staleOnce: new Set(seed.staleOnce ?? []),
    // The only sharing consent version a submission's sharing box is accepted at, when a test
    // says a newer one than legal-fixtures.mjs's was saved: every other version answers 409
    // `agreement_version_changed`, every time.
    sharingLatest: seed.sharingLatest ?? LATEST['social-media-sharing-consent'],
    agreeRequests: [],
    trusted: seed.trusted ?? false,
    // An Admin: no hourly or weekly upload limit.
    admin: seed.admin ?? false,
    settings: { ...SETTINGS, ...(seed.settings ?? {}) },
    deletedThemes: new Set(),
    stories: new Map(),
    keys: new Map(),
    // Uploads: the videos made for this session's drafts, when new ones were started, and
    // what the TUS server should do with the next PATCHes.
    videos: new Map(),
    // `uploadsAgo`: video or audio uploads started that many ms before the session began.
    uploadTimes: (seed.uploadsAgo ?? []).map((ms) => ({
      at: Date.now() - ms,
      image: false,
    })),
    uploadRequests: 0,
    // `aheadMs`: this session's stand-in for our server and Bunny runs that far ahead of the real
    // clock, as a test's page clock does (links end, Bunny drops unfinished uploads, by it).
    tus: { fail: 0, partial: 0, hold: false, aheadMs: 0 },
    // Pictures by path: { story, size, bytes (a Buffer once PUT) }.
    images: new Map(),
    // Erasure: `DELETE /v1/account` erases, then answers 500 (the queue failed after the commit).
    eraseThenFail: seed.eraseThenFail ?? false,
  };
  for (const story of seed.stories ?? []) {
    const now = new Date().toISOString();
    // `uploaded`: its video or audio file arrived at Bunny (submit checks it).
    if (story.videoId && story.uploaded)
      s.videos.set(story.videoId, {
        story: story.id,
        length: 1,
        received: 1,
        done: true,
        deleted: false,
      });
    s.stories.set(story.id, {
      version: 1,
      status: 'editing',
      bylineName: null,
      themeIds: [],
      submittedAt: null,
      createdAt: now,
      updatedAt: now,
      ...story,
    });
  }
  return s;
}

const sendJson = (
  res,
  status,
  body,
  headers = {},
  type = 'application/json',
) => {
  res.writeHead(status, {
    ...(body === undefined ? {} : { 'content-type': type }),
    'cache-control': 'private, no-store',
    ...headers,
  });
  res.end(body === undefined ? undefined : JSON.stringify(body));
};
const shareProblem = (res, status, title, code, extra = {}) =>
  sendJson(
    res,
    status,
    {
      type: 'about:blank',
      title,
      status,
      ...(code ? { code } : {}),
      ...extra,
    },
    {},
    'application/problem+json',
  );
const weak = (body) =>
  `W/"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}"`;
const collection = (req, res, body) => {
  const etag = weak(body);
  if (req.headers['if-none-match'] === etag)
    return sendJson(res, 304, undefined, { etag });
  return sendJson(res, 200, body, { etag });
};
const readJson = (req) =>
  new Promise((resolve, fail) => {
    // Joined as bytes before decoding: a character split across two chunks stays whole.
    const chunks = [];
    req.on('error', fail);
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(raw ? JSON.parse(raw) : undefined);
      } catch {
        resolve(null);
      }
    });
  });
const trimmed = (t) => [...(t ?? '').trim()].length;

/**
 * `uploaded`: whether the picture's file arrived, checked only when one story is read. One story
 * read (GetStory) also carries the owner's own player link once its file is processed (M3 plan
 * PR 2: a seeded story's `processing: 'ready'`), to the stub api-public-read's stand-in player.
 */
/** A draft: being edited and never sent (only these count as open drafts and expire). */
const isDraft = (st) => st.status === 'editing' && !st.submittedAt;
/** fn::story::deletes_at, with the default times. */
function deletesAt(st) {
  const after = (at, ms) => new Date(Date.parse(at) + ms).toISOString();
  if (isDraft(st)) return after(st.updatedAt, DRAFT_RETENTION_MS);
  if (st.status === 'editing') return after(st.updatedAt, EDITING_RETENTION_MS);
  if (st.status === 'rejected')
    return after(st.decidedAt ?? st.updatedAt, REJECTED_RETENTION_MS);
  return null;
}

function storyMine(s, id, st, uploaded = () => null, own = false) {
  const ready = own && st.processing === 'ready';
  return {
    id,
    version: st.version,
    slug: st.slug ?? `story-${id}`,
    status: st.status,
    // Part 1a: a seeded story's `mediaProblem: 'unusable'` (its file failed for good).
    mediaProblem: st.mediaProblem ?? null,
    // A seeded story's `unusableFile` (the system sent it back for that file); null
    // once it is sent again.
    unusableFile: st.unusableFile ?? null,
    unusableReason: st.unusableFile
      ? (st.unusableReason ?? 'unreadable')
      : null,
    title: st.title,
    body: st.body ?? null,
    bylineName: st.bylineName,
    primaryFormat: st.primaryFormat ?? 'written',
    media: st.videoId
      ? [
          {
            format: st.primaryFormat,
            playbackUrl: ready
              ? `${publicUrl}/embed/1/${st.videoId}?token=stub&expires=${Math.floor(Date.now() / 1000) + 3600}`
              : null,
            thumbnailUrl: null,
            width: ready && st.primaryFormat === 'video' ? 1920 : null,
            height: ready && st.primaryFormat === 'video' ? 1080 : null,
            durationSeconds: ready ? 30 : null,
            processing: st.processing ?? null,
          },
        ]
      : [],
    image: st.image
      ? {
          url: st.image.url,
          width: st.image.width,
          height: st.image.height,
          path: st.image.path,
          uploaded: uploaded(st.image.path),
        }
      : null,
    // A deleted theme is left out, as api-user does.
    themes: st.themeIds.map((id) => themeRef(s, id)).filter(Boolean),
    rejectionFeedback: st.rejectionFeedback ?? null,
    takenDown: st.status === 'hidden' && st.takenDown === true,
    submittedAt: st.submittedAt,
    approvedAt: null,
    createdAt: st.createdAt,
    updatedAt: st.updatedAt,
    // api-user's rule (fn::story::deletes_at) with the default times, from the last edit (this
    // stub doesn't renew uploads), or for a rejected story its decision (`decidedAt`, seeded).
    deletesAt: deletesAt(st),
    socialMediaSharingConsent: st.socialMediaSharingConsent ?? null,
    // GetStory only (REQ-TRN-026): a seeded story's `transcript`.
    ...(own ? { transcript: st.transcript ?? null } : {}),
  };
}

/**
 * "Download my data" (M2 plan PR 12): the session's own stories, consents and hearts in
 * api-user's `AccountExport` shape. Media as the real one gives them: ids and a link, no bytes.
 */
function myDataOf(s, token, mine, clerkUserId) {
  const generatedAt = new Date().toISOString();
  const linksExpireAt = new Date(Date.now() + WEEK_MS).toISOString();
  const none = (keys) => Object.fromEntries(keys.map((k) => [k, null]));
  return {
    about: {
      format: 'he-is-real-my-data',
      formatVersion: 3,
      generatedAt,
      linksExpireAt,
      summary: 'Your data from He Is Real Today (the e2e stand-in).',
      sections: { account: 'Your account.', stories: 'Your stories.' },
      notIncluded: ['Anyone else’s data.'],
    },
    account: { id: ACCOUNT.id, createdAt: ACCOUNT.createdAt, role: 'User' },
    signIn: {
      clerkUserId,
      firstName: 'Fixture',
      lastName: null,
      username: null,
      emailAddresses: [
        {
          emailAddress: `${token || 'fixture'}@example.org`,
          primary: true,
          verified: true,
        },
      ],
      phoneNumbers: [],
      connectedAccounts: [],
      profileImageUrl: null,
      twoFactorEnabled: false,
      createdAt: ACCOUNT.createdAt,
      lastSignInAt: ACCOUNT.createdAt,
      lastActiveAt: null,
    },
    stories: [...s.stories].reverse().map(([id, st]) => {
      // The export has no mediaProblem, unusableFile or unusableReason (StoryMine only, Part 1a).
      const {
        version: _v,
        takenDown: _t,
        media,
        mediaProblem: _p,
        unusableFile: _u,
        unusableReason: _r,
        ...rest
      } = storyMine(s, id, st);
      return {
        ...rest,
        // A page link only while the story is on the site.
        pageUrl:
          st.status === 'approved'
            ? `http://localhost/stories/${rest.slug}`
            : null,
        onSiteNow: st.status === 'approved',
        // The export has no player link (`playbackUrl`), only the MP4 one.
        media: media.map(({ playbackUrl: _l, ...m }) => ({
          ...m,
          bunnyVideoId: st.videoId,
          mp4Url: `https://vz-stub.b-cdn.net/${st.videoId}/play_720p.mp4?token=HS256-stub&expires=1`,
        })),
        // The story's status history; a story sent back has its moderator's entry.
        statusHistory: st.rejectionFeedback
          ? [
              {
                action: 'changesRequested',
                status: 'editing',
                actor: 'moderator',
                comment: st.rejectionFeedback,
                storyVersion: 1,
                at: st.updatedAt,
                publishedAt: null,
                hiddenReason: null,
                senderIp: null,
                senderEmail: null,
              },
            ]
          : [],
        publishedAt: null,
      };
    }),
    agreements: {
      termsOfUse: agreementOf(s.terms),
      testimonyConsent: agreementOf(s.testimony),
      sharingPrinciples: agreementOf(s.principles),
    },
    favourites: [...mine].map(([storyId]) => ({
      storyId,
      heartedAt: generatedAt,
      pageUrl: null,
    })),
    limits: {
      trusted: s.trusted,
      overrides: null,
      overridesChangedAt: null,
      effective: {
        ...none(['openDraftsMax', 'submissionsPer7Days', 'uploadsPer7Days']),
        uploadRequestsPerHour: 10,
        videoMaxBytes: 4 * 1024 * MIB,
        audioMaxBytes: 500 * MIB,
        mediaMaxSeconds: 900,
      },
    },
    submissions: [],
    recentUploads: [],
    uploads: [],
    requestKeys: [],
  };
}

/** The same field checks as api-user (story-input.ts): 400 with pointers, never the values. */
/** GET /v1/account/limits: the session's settings, and its own limits (trusted: none). */
function limitsOf(s) {
  const open = [...s.stories.values()].filter(isDraft).length;
  const recent = [...s.stories.values()]
    .map((x) => (x.submittedAt ? Date.parse(x.submittedAt) : 0))
    .filter((t) => t + WEEK_MS > Date.now())
    .sort((a, b) => a - b);
  const per7Days = s.trusted ? null : s.settings.submissionsPer7Days;
  const next =
    per7Days !== null && recent.length >= per7Days
      ? new Date(recent[recent.length - per7Days] + WEEK_MS).toISOString()
      : null;
  return {
    storyText: { min: s.settings.storyTextMin, max: s.settings.storyTextMax },
    themes: { min: s.settings.themesMin, max: s.settings.themesMax },
    openDrafts: { max: s.trusted ? null : s.settings.openDraftsMax, open },
    submissions: {
      per7Days,
      usedIn7Days: recent.length,
      nextAvailableAt: next,
    },
    uploads: uploadLimitsOf(s),
  };
}

/**
 * The upload half of the limits: trusted has no weekly limit and the ceilings, an Admin
 * neither the hourly nor the weekly one. Every grant
 * counts per hour; only video and audio files per 7 days, so a picture checks the hour only.
 */
function uploadLimitsOf(s, format = 'video') {
  const now = Date.now();
  const recent = s.uploadTimes
    .filter((t) => t.at + WEEK_MS > now)
    .sort((a, b) => a.at - b.at);
  const hour = recent.filter((t) => t.at + 3600_000 > now).map((t) => t.at);
  const week = recent.filter((t) => !t.image).map((t) => t.at);
  const perHour = s.admin ? null : s.settings.uploadRequestsPerHour;
  const per7Days = s.trusted || s.admin ? null : s.settings.uploadsPer7Days;
  const byHour =
    perHour !== null && hour.length >= perHour
      ? hour[hour.length - perHour] + 3600_000
      : null;
  const byWeek =
    format !== 'image' && per7Days !== null && week.length >= per7Days
      ? week[week.length - per7Days] + WEEK_MS
      : null;
  const next = Math.max(byHour ?? 0, byWeek ?? 0);
  return {
    videoMaxBytes: s.trusted ? 10737418240 : s.settings.videoMaxBytes,
    audioMaxBytes: s.trusted ? 2147483648 : s.settings.audioMaxBytes,
    maxDurationSeconds: s.trusted ? 10800 : s.settings.mediaMaxSeconds,
    // The same for everyone, trusted too (Joel, 2026-11-20).
    imageMaxBytes: s.settings.imageMaxBytes,
    perHour,
    per7Days,
    usedIn7Days: week.length,
    nextAvailableAt: next ? new Date(next).toISOString() : null,
  };
}

/** The types api-user accepts. */
const UPLOAD_TYPES = {
  video: ['video/mp4', 'video/quicktime', 'video/webm'],
  audio: [
    'audio/mpeg',
    'audio/mp4',
    'audio/x-m4a',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/ogg',
  ],
};
/** The stub's stand-in for sha256(libraryId + key + expires + videoId). */
const tusSignature = (expires, videoId) =>
  createHash('sha256')
    .update(`stub-library-key${expires}${videoId}`)
    .digest('hex');
/** The stub's stand-in for a presigned PUT's signature: the path and the exact size. */
const s3Signature = (path, size, expires) =>
  createHash('sha256')
    .update(`stub-zone-password${path}${size}${expires}`)
    .digest('hex');
/** TUS uploads by id: { session, videoId, length, received }. */
const tusUploads = new Map();

// An edit over a maximum is refused only if it makes it worse (Joel, 2026-10-30: trimming a draft
// that's over a newly lowered limit is saved); `current` is the stored story, none on create.
/** A text's length as api-user and the database count it: characters (code points). */
const chars = (text) => [...text].length;

function fieldErrors(b, allowed, s, current) {
  const errors = [];
  if (!b || typeof b !== 'object' || Array.isArray(b)) {
    return [{ pointer: '', message: 'a JSON object' }];
  }
  for (const k of Object.keys(b)) {
    if (!allowed.includes(k))
      errors.push({ pointer: `/${k}`, message: 'not a field you can set' });
  }
  if (
    'title' in b &&
    (typeof b.title !== 'string' ||
      !b.title.trim() ||
      [...b.title.trim()].length > 140) // characters, as api-user counts them
  )
    errors.push({ pointer: '/title', message: '1–140 characters' });
  if (
    'body' in b &&
    b.body !== null &&
    (typeof b.body !== 'string' ||
      (chars(b.body) > s.settings.storyTextMax &&
        chars(b.body) > chars(current?.body ?? '')))
  )
    errors.push({
      pointer: '/body',
      message: `at most ${s.settings.storyTextMax} characters`,
    });
  if (
    'bylineName' in b &&
    b.bylineName !== null &&
    (typeof b.bylineName !== 'string' || chars(b.bylineName.trim()) > 80)
  )
    errors.push({ pointer: '/bylineName', message: 'at most 80 characters' });
  // Any number up to the hard ceiling: the settings' count is checked at submit only.
  if (
    'themeIds' in b &&
    (!Array.isArray(b.themeIds) ||
      b.themeIds.length > 20 ||
      new Set(b.themeIds).size !== b.themeIds.length)
  )
    errors.push({ pointer: '/themeIds', message: 'at most 20, no repeats' });
  return errors;
}

/** A theme chosen that doesn't exist (any more): an admin deleted it meanwhile. */
const gone = (s, b) =>
  Array.isArray(b?.themeIds) && b.themeIds.some((id) => !themeRef(s, id));
const themesGone = (res) =>
  shareProblem(res, 400, 'Bad request', 'themes_changed', {
    detail: 'Themes have changed, please choose again',
    errors: [{ pointer: '/themeIds', message: 'a theme that doesn’t exist' }],
  });

/** Idempotency-Key: replay the stored answer; 422 for the same key with another body. */
function idempotent(s, req, res, body, run) {
  const key = req.headers['idempotency-key'];
  if (!key || key.length < 16 || key.length > 128)
    return shareProblem(res, 400, 'Bad request', 'idempotency_key_required');
  const hash = JSON.stringify([
    req.method,
    req.url,
    body ?? null,
    req.headers['if-match'] ?? null,
  ]);
  const stored = s.keys.get(key);
  if (stored) {
    if (stored.hash !== hash)
      return shareProblem(
        res,
        422,
        'Unprocessable entity',
        'idempotency_key_reused',
      );
    return sendJson(res, stored.status, stored.body, stored.headers);
  }
  const answer = run();
  if (answer.status < 300) s.keys.set(key, { hash, ...answer });
  return sendJson(res, answer.status, answer.body, answer.headers);
}

const ifMatchOf = (req) => {
  const raw = req.headers['if-match'];
  if (raw === undefined) return undefined;
  const m = /^"(\d+)"$/.exec(raw.trim());
  return m ? Number(m[1]) : -1;
};

async function handleShare(req, res, path, url, s) {
  if (path === '/v1/account/limits' && req.method === 'GET') {
    return collection(req, res, limitsOf(s));
  }
  if (path === '/v1/themes' && req.method === 'GET') {
    return collection(req, res, { data: themesOf(s) });
  }
  if (path === '/v1/account/stories' && req.method === 'GET') {
    const status = url.searchParams.get('status');
    const data = [...s.stories]
      .filter(([, st]) => !status || st.status === status)
      .reverse()
      .map(([id, st]) => storyMine(s, id, st));
    return collection(req, res, { data, nextCursor: null });
  }
  const mine = /^\/v1\/account\/stories\/([^/]+)$/.exec(path);
  if (mine && req.method === 'GET') {
    const st = s.stories.get(mine[1]);
    if (!st) return shareProblem(res, 404, 'Not found');
    const etag = `"${st.version}"`;
    // As api-user: a picture whose file hasn't arrived is never answered 304.
    const arrived = (p) => !!s.images.get(p)?.bytes;
    if (
      req.headers['if-none-match'] === etag &&
      (!st.image || arrived(st.image.path))
    )
      return sendJson(res, 304, undefined, { etag });
    return sendJson(res, 200, storyMine(s, mine[1], st, arrived, true), {
      etag,
    });
  }
  if (path === '/v1/stories' && req.method === 'POST') {
    // Plan 4e: the latest terms of use and testimony consent first (the database's rule).
    if (refusedForAgreements(res, s)) return;
    const b = await readJson(req);
    const errors = fieldErrors(
      b,
      ['title', 'body', 'bylineName', 'primaryFormat', 'themeIds'],
      s,
    );
    if (b && !('title' in b))
      errors.push({ pointer: '/title', message: 'required' });
    if (b && b.primaryFormat === 'written' && !trimmed(b.body))
      errors.push({
        pointer: '/body',
        message: 'a written story needs its text',
      });
    if (errors.length)
      return shareProblem(res, 400, 'Bad request', 'validation_failed', {
        errors,
      });
    if (gone(s, b)) return themesGone(res);
    return idempotent(s, req, res, b, () => {
      const open = [...s.stories.values()].filter(isDraft).length;
      const max = limitsOf(s).openDrafts.max;
      if (max !== null && open >= max) {
        return {
          status: 409,
          body: {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'draft_limit_reached',
            detail:
              'You already have as many drafts open as you can. Continue one of them, or submit one first.',
          },
          headers: { 'content-type': 'application/problem+json' },
        };
      }
      const id = `e2e${++seq}`;
      const now = new Date().toISOString();
      s.stories.set(id, {
        version: 1,
        status: 'editing',
        title: b.title.trim(),
        body: b.body ?? null,
        bylineName: b.bylineName?.trim() || null,
        primaryFormat: b.primaryFormat,
        themeIds: b.themeIds ?? [],
        submittedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      return {
        status: 201,
        body: { id, version: 1 },
        headers: { location: `/v1/account/stories/${id}`, etag: '"1"' },
      };
    });
  }
  const edit = /^\/v1\/stories\/([^/]+)$/.exec(path);
  const startEditing = /^\/v1\/stories\/([^/]+)\/edit$/.exec(path);
  // DeleteStory (any state) and StartEditingStory: the same rules as api-user.
  if (
    (edit && req.method === 'DELETE') ||
    (startEditing && req.method === 'POST')
  ) {
    const id = (edit ?? startEditing)[1];
    const st = s.stories.get(id);
    if (!st) return shareProblem(res, 404, 'Not found');
    const v = ifMatchOf(req);
    if (v === undefined)
      return shareProblem(
        res,
        428,
        'Precondition required',
        'if_match_required',
      );
    if (v !== st.version)
      return shareProblem(res, 412, 'Precondition failed', 'stale_version');
    if (edit) {
      s.stories.delete(id);
      return sendJson(res, 204, undefined);
    }
    if (!['pending', 'approved', 'hidden'].includes(st.status))
      return shareProblem(res, 409, 'Conflict', 'story_not_editable', {
        detail:
          'Only a story waiting for review, published or not on the site right now can be edited',
      });
    st.status = 'editing';
    st.rejectionFeedback = null;
    st.version += 1;
    st.updatedAt = new Date().toISOString();
    return sendJson(
      res,
      200,
      { id, version: st.version },
      { etag: `"${st.version}"` },
    );
  }
  if (edit && req.method === 'PATCH') {
    if (refusedForAgreements(res, s)) return;
    const st = s.stories.get(edit[1]);
    if (!st) return shareProblem(res, 404, 'Not found');
    const v = ifMatchOf(req);
    if (v === undefined)
      return shareProblem(
        res,
        428,
        'Precondition required',
        'if_match_required',
      );
    if (v !== st.version)
      return shareProblem(res, 412, 'Precondition failed', 'stale_version');
    if (st.status !== 'editing')
      return shareProblem(res, 409, 'Conflict', 'story_locked');
    const b = await readJson(req);
    const errors = fieldErrors(
      b,
      ['title', 'body', 'bylineName', 'themeIds', 'image'],
      s,
      st,
    );
    if (b && 'image' in b && b.image !== null) {
      errors.push({ pointer: '/image', message: 'null (removes the picture)' });
    }
    if (
      b &&
      'body' in b &&
      (st.primaryFormat ?? 'written') === 'written' &&
      !trimmed(b.body)
    )
      errors.push({
        pointer: '/body',
        message: 'a written story needs its text',
      });
    if (errors.length)
      return shareProblem(res, 400, 'Bad request', 'validation_failed', {
        errors,
      });
    if (gone(s, b)) return themesGone(res);
    if ('title' in b) st.title = b.title.trim();
    if ('body' in b) st.body = b.body;
    if ('bylineName' in b) st.bylineName = b.bylineName?.trim() || null;
    if ('themeIds' in b) st.themeIds = b.themeIds;
    // The picture's file stays (api-user never deletes one: the clean-up sweep does).
    if ('image' in b) st.image = null;
    st.version += 1;
    st.updatedAt = new Date().toISOString();
    return sendJson(
      res,
      200,
      { id: edit[1], version: st.version },
      { etag: `"${st.version}"` },
    );
  }
  const submit = /^\/v1\/stories\/([^/]+)\/submit$/.exec(path);
  if (submit && req.method === 'POST') {
    if (refusedForAgreements(res, s)) return;
    const st = s.stories.get(submit[1]);
    if (!st) return shareProblem(res, 404, 'Not found');
    const v = ifMatchOf(req);
    if (v === undefined)
      return shareProblem(
        res,
        428,
        'Precondition required',
        'if_match_required',
      );
    // Plan 4e: the optional body's social media sharing consent, recorded on the story with the
    // submission (both or neither), only on the latest version.
    const body = await readJson(req);
    const share = body?.socialMediaSharingConsent;
    if (
      body === null ||
      (body !== undefined &&
        (typeof body !== 'object' ||
          Object.keys(body).some((k) => k !== 'socialMediaSharingConsent'))) ||
      (share !== undefined &&
        (share === null ||
          typeof share !== 'object' ||
          Object.keys(share).some((k) => k !== 'version') ||
          !Number.isInteger(share.version) ||
          share.version < 0))
    )
      return shareProblem(res, 400, 'Bad request', 'validation_failed');
    return idempotent(s, req, res, body, () => {
      const p = (status, title, code, extra = {}) => ({
        status,
        body: { type: 'about:blank', title, status, code, ...extra },
        headers: { 'content-type': 'application/problem+json' },
      });
      if (v !== st.version)
        return p(412, 'Precondition failed', 'stale_version');
      if (
        share &&
        (s.staleOnce.delete('social-media-sharing-consent') ||
          share.version !== s.sharingLatest)
      )
        return p(409, 'Conflict', 'agreement_version_changed');
      if (st.status !== 'editing')
        return p(409, 'Conflict', 'story_not_submittable');
      // The themes, at submit only (themes plan v3): every one still there, then
      // themesMin–themesMax.
      const { storyTextMin, themesMin: min, themesMax: max } = s.settings;
      if (st.themeIds.some((id) => !themeRef(s, id)))
        return p(400, 'Bad request', 'themes_changed', {
          detail: 'Themes have changed, please choose again',
          errors: [
            { pointer: '/themeIds', message: 'a theme that doesn’t exist' },
          ],
        });
      if (st.themeIds.length < min || st.themeIds.length > max)
        return p(400, 'Bad request', 'theme_count', {
          detail:
            min === max
              ? `Choose ${max} ${max === 1 ? 'theme' : 'themes'}`
              : min === 0
                ? `Choose up to ${max} ${max === 1 ? 'theme' : 'themes'}`
                : `Choose ${min}–${max} themes`,
          errors: [
            { pointer: '/themeIds', message: `from ${min} to ${max} themes` },
          ],
        });
      // As api-user: a picture whose file never arrived can't be submitted.
      if (st.image?.path && !s.images.get(st.image.path)?.bytes)
        return p(400, 'Bad request', 'image_not_uploaded', {
          detail:
            'Your picture hasn’t finished uploading. Add it again, or remove it, then submit your story.',
        });
      // As api-user: a picture over the largest picture file in force now (imageMaxBytes).
      if (
        st.image?.path &&
        s.images.get(st.image.path).bytes.length > s.settings.imageMaxBytes
      )
        return p(400, 'Bad request', 'image_not_uploaded', {
          detail:
            'Your picture is larger than we can take now. Add a smaller one, or remove it, then submit your story.',
        });
      if ((st.primaryFormat ?? 'written') !== 'written') {
        const video = st.videoId ? s.videos.get(st.videoId) : undefined;
        if (!video?.done)
          return p(409, 'Conflict', 'media_not_uploaded', {
            detail: `Your ${st.primaryFormat === 'audio' ? 'audio' : 'video'} hasn’t finished uploading yet. Upload it, then submit your story.`,
          });
        // As api-user, which asks Bunny: the size that arrived, against the limit in force now.
        const audio = st.primaryFormat === 'audio';
        const { videoMaxBytes, audioMaxBytes } = limitsOf(s).uploads;
        if (video.length > (audio ? audioMaxBytes : videoMaxBytes))
          return p(409, 'Conflict', 'media_over_limit', {
            detail: `Your ${audio ? 'audio' : 'video'} is bigger than we can take now. Please upload a smaller one, then submit your story.`,
          });
      }
      const written = (st.primaryFormat ?? 'written') === 'written';
      // Every limit in force applies at submit (Joel, 2026-10-30: no grandfathering).
      const { storyTextMax } = s.settings;
      if (written && chars(st.body ?? '') > storyTextMax)
        return p(400, 'Bad request', 'story_text_too_long', {
          detail: `Your story is longer than the current limit of ${storyTextMax} characters. Shorten it, then submit.`,
          limit: storyTextMax,
          errors: [
            { pointer: '/body', message: `at most ${storyTextMax} characters` },
          ],
        });
      if (written && trimmed(st.body) < storyTextMin)
        return p(400, 'Bad request', 'story_text_too_short', {
          errors: [
            {
              pointer: '/body',
              message: `at least ${storyTextMin} characters`,
            },
          ],
        });
      const next = limitsOf(s).submissions.nextAvailableAt;
      if (!st.submittedAt && next)
        return p(409, 'Conflict', 'weekly_submission_limit_reached', {
          detail:
            'You’ve submitted as many stories for review as you can for now. Your draft is saved, so you can submit it later.',
          availableAt: next,
        });
      st.status = 'pending';
      st.rejectionFeedback = null; // the note shows only while it's sent back
      st.unusableFile = null; // Worked out from the newest status entry
      st.submittedAt ??= new Date().toISOString();
      st.version += 1;
      if (share)
        st.socialMediaSharingConsent = {
          version: share.version,
          agreedAt: new Date().toISOString(),
        };
      return {
        status: 200,
        body: { id: submit[1], version: st.version },
        headers: { etag: `"${st.version}"` },
      };
    });
  }
  const uploadUrl = /^\/v1\/stories\/([^/]+)\/upload-url$/.exec(path);
  if (uploadUrl && req.method === 'POST') {
    s.uploadRequests += 1;
    if (refusedForAgreements(res, s)) return;
    const st = s.stories.get(uploadUrl[1]);
    if (!st) return shareProblem(res, 404, 'Not found');
    const v = ifMatchOf(req);
    if (v === undefined)
      return shareProblem(
        res,
        428,
        'Precondition required',
        'if_match_required',
      );
    const b = (await readJson(req)) ?? {};
    // As api-user: the key is looked up first, so a retry after a lost answer replays the same
    // video and version even once the story has moved on (Codex #133 round 1).
    return idempotent(s, req, res, b, () => {
      const p = (status, title, code, extra = {}) => ({
        status,
        body: { type: 'about:blank', title, status, code, ...extra },
        headers: { 'content-type': 'application/problem+json' },
      });
      if (v !== st.version)
        return p(412, 'Precondition failed', 'stale_version');
      if (st.status !== 'editing') return p(409, 'Conflict', 'story_locked');
      const limits = uploadLimitsOf(s);
      const errors = [];
      if (b.format === 'image') {
        // As api-user (uploads.ts, checkImage): WebP, the setting's imageMaxBytes, 1–4096 px
        // (no smallest size), 1:3..3:1.
        const { width: w, height: h } = b;
        if (b.contentType !== 'image/webp')
          errors.push({ pointer: '/contentType', message: 'a WebP image' });
        if (!(b.fileSizeBytes > 0) || b.fileSizeBytes > limits.imageMaxBytes)
          errors.push({
            pointer: '/fileSizeBytes',
            message: `at most ${limits.imageMaxBytes} bytes`,
          });
        if (
          ![w, h].every((x) => Number.isInteger(x) && x >= 1 && x <= 4096) ||
          w > h * 3 ||
          h > w * 3
        )
          errors.push({
            pointer: '/width',
            message: 'a size and shape we take',
          });
        const expected = b.expectedImage;
        if (expected !== null && typeof expected !== 'string')
          errors.push({
            pointer: '/expectedImage',
            message:
              'the path of the story’s picture as you were shown it, or null',
          });
        if (errors.length)
          return p(400, 'Bad request', 'validation_failed', { errors });
        // Whatever the version: another tab's picture is replaced only by the person's choice.
        if ((st.image?.path ?? null) !== expected)
          return p(409, 'Conflict', 'image_changed', {
            detail:
              'Your story’s picture was changed in another tab or window.',
          });
        // Per hour only: pictures never count towards the weekly limit (Joel, 2026-10-30).
        const hourly = uploadLimitsOf(s, 'image').nextAvailableAt;
        if (hourly)
          return p(409, 'Conflict', 'upload_limit_reached', {
            detail: 'You’ve started as many uploads as you can for now.',
            availableAt: hourly,
          });
        const path = `stories/${uploadUrl[1]}/${randomUUID().replace(/-/g, '')}.webp`;
        const url = `http://${req.headers.host}/__s3/${path}`;
        s.images.set(path, {
          story: uploadUrl[1],
          size: b.fileSizeBytes,
          bytes: null,
        });
        s.uploadTimes.push({ at: Date.now(), image: true });
        st.image = {
          path,
          url,
          width: w,
          height: h,
        };
        st.version += 1;
        st.updatedAt = new Date().toISOString();
        const expires = Math.floor(Date.now() / 1000) + 600;
        return {
          status: 200,
          body: {
            id: uploadUrl[1],
            version: st.version,
            provider: 'bunny_s3',
            path,
            uploadUrl: `${url}?X-Amz-Expires=${expires}&X-Amz-Signature=${s3Signature(path, b.fileSizeBytes, expires)}`,
            method: 'PUT',
            headers: { 'Content-Type': 'image/webp', 'If-None-Match': '*' },
            expiresAt: new Date(expires * 1000).toISOString(),
          },
          headers: { etag: `"${st.version}"` },
        };
      }
      if (b.format !== st.primaryFormat)
        errors.push({
          pointer: '/format',
          message: `this is a ${st.primaryFormat} story`,
        });
      else if (!UPLOAD_TYPES[b.format].includes(b.contentType))
        errors.push({ pointer: '/contentType', message: 'not a type we take' });
      const max =
        b.format === 'audio' ? limits.audioMaxBytes : limits.videoMaxBytes;
      if (!(b.fileSizeBytes > 0) || b.fileSizeBytes > max)
        errors.push({
          pointer: '/fileSizeBytes',
          message: `at most ${max} bytes`,
        });
      if (
        b.durationSeconds !== undefined &&
        b.durationSeconds > limits.maxDurationSeconds
      )
        errors.push({
          pointer: '/durationSeconds',
          message: `at most ${limits.maxDurationSeconds} seconds`,
        });
      if (errors.length)
        return p(400, 'Bad request', 'validation_failed', { errors });
      const sign = (videoId) => {
        // As the database's fn::upload::link_ends with the default upload times: 10 minutes to
        // start, plus 9 h 50 min for a video or 2 h for an audio file (MA4 D).
        const expires =
          Math.floor(nowOf(s) / 1000) +
          600 +
          (st.primaryFormat === 'audio' ? 7200 : 35400);
        return {
          status: 200,
          body: {
            id: uploadUrl[1],
            version: st.version,
            provider: 'bunny_tus',
            uploadUrl: `http://${req.headers.host}/tusupload`,
            method: 'POST',
            headers: {
              AuthorizationSignature: tusSignature(expires, videoId),
              AuthorizationExpire: String(expires),
              VideoId: videoId,
              LibraryId: '42',
            },
            expiresAt: new Date(expires * 1000).toISOString(),
          },
          headers: { etag: `"${st.version}"` },
        };
      };
      if (b.resume === true) {
        const video = st.videoId && s.videos.get(st.videoId);
        if (!video || video.done)
          return p(409, 'Conflict', 'nothing_to_resume');
        return sign(st.videoId);
      }
      if (limits.nextAvailableAt)
        return p(409, 'Conflict', 'upload_limit_reached', {
          detail: 'You’ve started as many uploads as you can for now.',
          availableAt: limits.nextAvailableAt,
        });
      // One video per draft: the old one is deleted at once (api-user does it at Bunny).
      if (st.videoId) s.videos.get(st.videoId).deleted = true;
      const videoId = randomUUID();
      s.videos.set(videoId, {
        story: uploadUrl[1],
        length: null,
        received: 0,
        done: false,
        deleted: false,
        // What the request said of the file (the recorder's own type and length, BR1, BR2).
        contentType: b.contentType,
        durationSeconds: b.durationSeconds ?? null,
      });
      s.uploadTimes.push({ at: Date.now(), image: false });
      st.videoId = videoId;
      // As api-user's database write (thumbnail crop): a new video takes the thumbnail off.
      if (b.format === 'video') st.image = null;
      // Part 1a: worked out from the file, so a new one clears it.
      st.mediaProblem = null;
      st.processing = null;
      st.version += 1;
      st.updatedAt = new Date().toISOString();
      return sign(videoId);
    });
  }
  return false;
}

/** The presigned PUT and signed GET standing in for Bunny Storage's (the images zone). */
async function handleS3(req, res, url) {
  const path = decodeURIComponent(url.pathname.slice('/__s3/'.length));
  const session = [...sessions.values()].find((x) => x.images.has(path));
  const image = session?.images.get(path);
  if (req.method === 'GET') {
    if (!image?.bytes) {
      res.writeHead(404);
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'image/webp' });
    return res.end(image.bytes);
  }
  if (req.method !== 'PUT') return false;
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  const expires = Number(url.searchParams.get('X-Amz-Expires'));
  if (
    !image ||
    url.searchParams.get('X-Amz-Signature') !==
      s3Signature(path, Number(req.headers['content-length']), expires) ||
    expires * 1000 < Date.now() ||
    req.headers['content-type'] !== 'image/webp' ||
    req.headers['if-none-match'] !== '*' ||
    body.length !== image.size
  ) {
    res.writeHead(403);
    return res.end();
  }
  if (image.bytes) {
    res.writeHead(412);
    return res.end();
  }
  image.bytes = body;
  res.writeHead(200);
  return res.end();
}

/** The time by a session's stand-in clock (its `tus.aheadMs`). */
const nowOf = (s) => Date.now() + (s?.tus.aheadMs ?? 0);

/**
 * The TUS server standing in for Bunny Stream's (tus 1.0.0, the parts tus-js-client uses). As
 * Bunny (tested on dev, 29 December 2026): an unfinished upload is dropped once the link it was
 * created with ends (404 from then on), whatever link later requests carry; a new upload of the
 * same video starts from zero. Each creation is counted on the video (`creations`).
 */
async function handleTus(req, res, path) {
  const tusHeaders = {
    'tus-resumable': '1.0.0',
    'cache-control': 'no-store',
  };
  if (path === '/tusupload' && req.method === 'POST') {
    const videoId = req.headers['videoid'];
    const expires = req.headers['authorizationexpire'];
    const session = [...sessions.values()].find((x) => x.videos.has(videoId));
    const video = session?.videos.get(videoId);
    if (
      !video ||
      video.deleted ||
      req.headers['authorizationsignature'] !==
        tusSignature(expires, videoId) ||
      Number(expires) * 1000 < nowOf(session)
    ) {
      res.writeHead(401, tusHeaders);
      return res.end();
    }
    const length = Number(req.headers['upload-length']);
    const id = randomUUID();
    tusUploads.set(id, {
      session,
      videoId,
      length,
      received: 0,
      endsAt: Number(expires) * 1000,
    });
    video.length = length;
    video.creations = (video.creations ?? 0) + 1;
    // A new upload of the video starts from zero.
    video.received = 0;
    video.bytes = null;
    res.writeHead(201, {
      ...tusHeaders,
      location: `http://${req.headers.host}/tusupload/${id}`,
    });
    return res.end();
  }
  const one = /^\/tusupload\/([0-9a-f-]{36})$/.exec(path);
  let upload = one && tusUploads.get(one[1]);
  // Unfinished when the link it began with ended: dropped.
  if (
    upload &&
    upload.received < upload.length &&
    nowOf(upload.session) >= upload.endsAt
  ) {
    tusUploads.delete(one[1]);
    upload = undefined;
  }
  if (one && !upload) {
    res.writeHead(404, tusHeaders);
    return res.end();
  }
  if (one && req.method === 'HEAD') {
    res.writeHead(200, {
      ...tusHeaders,
      'upload-offset': String(upload.received),
      'upload-length': String(upload.length),
    });
    return res.end();
  }
  if (one && req.method === 'PATCH') {
    const s = upload.session;
    const offset = Number(req.headers['upload-offset']);
    const chunks = [];
    // The browser gave up (pause, cancel): the response closes before it's written.
    let closed = false;
    res.on('close', () => (closed = !res.writableEnded));
    for await (const c of req) chunks.push(c);
    const keep = (bytes) => {
      upload.received += bytes.length;
      const v = s.videos.get(upload.videoId);
      v.received = upload.received;
      // What left the browser, as it arrived (M2: no location or device in it).
      v.bytes = Buffer.concat([v.bytes ?? Buffer.alloc(0), bytes]);
    };
    if (s.tus.fail > 0) {
      s.tus.fail -= 1;
      // The connection dropped part-way: the first `partial` bytes arrived.
      if (s.tus.partial > 0) {
        keep(Buffer.concat(chunks).subarray(0, s.tus.partial));
        s.tus.partial = 0;
      }
      res.writeHead(403, tusHeaders);
      return res.end();
    }
    // Held: nothing arrives until the test lets it through (or the browser gives up).
    while (s.tus.hold && !closed) await new Promise((r) => setTimeout(r, 50));
    if (closed) return;
    if (offset !== upload.received) {
      res.writeHead(409, tusHeaders);
      return res.end();
    }
    keep(Buffer.concat(chunks));
    const video = s.videos.get(upload.videoId);
    if (upload.received >= upload.length) video.done = !video.deleted;
    res.writeHead(204, {
      ...tusHeaders,
      'upload-offset': String(upload.received),
    });
    return res.end();
  }
  return false;
}

/** The session's submit-flow state, made on first use. */
const shareSession = (id) => {
  if (!sessions.has(id)) sessions.set(id, newSession(id));
  return sessions.get(id);
};

/** Every error report received (`POST /v1/error-reports`). */
const errorReports = [];

async function handle(req, res) {
  const origin = req.headers.origin;
  if (origin && origins.includes(origin)) {
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
    res.setHeader(
      'access-control-expose-headers',
      'ETag,Location,Upload-Offset,Upload-Length,Tus-Resumable',
    );
  }
  const url = new URL(req.url ?? '/', 'http://stub');
  const path = url.pathname;
  if (req.method === 'OPTIONS') {
    if (origin && origins.includes(origin)) {
      res.setHeader(
        'access-control-allow-methods',
        'GET,HEAD,POST,PUT,PATCH,DELETE',
      );
      res.setHeader(
        'access-control-allow-headers',
        'Authorization,Content-Type,If-Match,If-None-Match,Idempotency-Key,traceparent,' +
          // Bunny Stream's TUS headers (the stand-in at /tusupload)
          'Tus-Resumable,Upload-Length,Upload-Metadata,Upload-Offset,AuthorizationSignature,AuthorizationExpire,VideoId,LibraryId',
      );
      res.setHeader('access-control-max-age', '600');
    }
    res.writeHead(204);
    return res.end();
  }
  if (path === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({ status: 'ok', service: 'api-user', db: 'up' }),
    );
  }
  // The browser's error reports: no sign-in. Kept in memory for the tests to read
  // back (`GET /__e2e/error-reports`, not part of api-user).
  if (path === '/v1/error-reports' && req.method === 'POST') {
    const report = await readJson(req);
    if (report && typeof report === 'object') errorReports.push(report);
    res.writeHead(204);
    return res.end();
  }
  if (path === '/__e2e/error-reports' && req.method === 'GET')
    return sendJson(res, 200, { reports: errorReports });
  // Test set-up only (not part of api-user): a session's starting state for the submit flow.
  const seed = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})$/.exec(path);
  if (seed && req.method === 'POST') {
    const raw = await readJson(req);
    const body = raw === undefined ? {} : raw;
    sessions.set(seed[1], newSession(seed[1], body));
    res.writeHead(204);
    return res.end();
  }
  // Test set-up only: the session's agreements change after the page loaded (`{ terms,
  // testimony, principles }`: a version, or null), as when a newer version is saved: the person's version is
  // older than the latest from then on.
  const agreementsSet =
    /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/agreements$/.exec(path);
  if (agreementsSet && req.method === 'POST') {
    const s = shareSession(agreementsSet[1]);
    const body = (await readJson(req)) ?? {};
    s.terms = seeded(body.terms, s.terms);
    s.testimony = seeded(body.testimony, s.testimony);
    s.principles = seeded(body.principles, s.principles);
    res.writeHead(204);
    return res.end();
  }
  // Test read-back only: the agreements the session sent (`POST /v1/account/agreements/…`).
  const agreedOf = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/agreed$/.exec(path);
  if (agreedOf && req.method === 'GET')
    return sendJson(res, 200, {
      requests: shareSession(agreedOf[1]).agreeRequests,
    });
  // Test set-up only: the session's settings change after the page loaded (an admin lowers a
  // limit), so the page's numbers are stale and the server's refusal answers instead.
  const settingsSet = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/settings$/.exec(
    path,
  );
  if (settingsSet && req.method === 'POST') {
    Object.assign(
      shareSession(settingsSet[1]).settings,
      (await readJson(req)) ?? {},
    );
    res.writeHead(204);
    return res.end();
  }
  // Test set-up only: an admin deletes a theme while the person is choosing. As the
  // database's theme_delete does, it comes off every story carrying it, which moves each one's
  // version on.
  const themeGone = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/delete-theme$/.exec(
    path,
  );
  if (themeGone && req.method === 'POST') {
    const s = shareSession(themeGone[1]);
    const id = url.searchParams.get('id');
    s.deletedThemes.add(id);
    for (const st of s.stories.values()) {
      if (!st.themeIds?.includes(id)) continue;
      st.themeIds = st.themeIds.filter((t) => t !== id);
      st.version += 1;
    }
    res.writeHead(204);
    return res.end();
  }
  // Test set-up only: a background write (as media processing finishing does) moves a story's
  // version on without changing anything the person wrote or chose
  // (`POST /__e2e/sessions/<id>/processed?story=`); with `&ready=1` the video host has also
  // finished processing its video, so its owner's read reports the video's shape.
  const processed = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/processed$/.exec(
    path,
  );
  if (processed && req.method === 'POST') {
    const st = shareSession(processed[1]).stories.get(
      url.searchParams.get('story'),
    );
    if (!st) return sendJson(res, 404, {});
    st.version += 1;
    if (url.searchParams.get('ready') === '1') st.processing = 'ready';
    res.writeHead(204);
    return res.end();
  }
  // Test set-up only: what the TUS server does with the next PATCHes ({ fail: n, partial: bytes kept of a failed one, hold: bool }),
  // and how far its clock for the session runs ahead ({ aheadMs }).
  const tusSet = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/tus$/.exec(path);
  if (tusSet && req.method === 'POST') {
    Object.assign(shareSession(tusSet[1]).tus, (await readJson(req)) ?? {});
    res.writeHead(204);
    return res.end();
  }
  // Test read-back only: the session's upload requests and what reached each video.
  const uploadsOf = /^\/__e2e\/sessions\/([a-z0-9-]{1,64})\/uploads$/.exec(
    path,
  );
  if (uploadsOf && req.method === 'GET') {
    const s = shareSession(uploadsOf[1]);
    return sendJson(res, 200, {
      requests: s.uploadRequests,
      videos: [...s.videos].map(([id, { bytes, ...v }]) => ({
        id,
        ...v,
        bytes: bytes ? bytes.toString('base64') : null,
      })),
      images: [...s.images].map(([path, i]) => ({
        path,
        story: i.story,
        size: i.size,
        bytes: i.bytes ? i.bytes.toString('base64') : null,
      })),
    });
  }
  if (path.startsWith('/__s3/')) {
    if ((await handleS3(req, res, url)) !== false) return;
  }
  if (path === '/tusupload' || path.startsWith('/tusupload/')) {
    if ((await handleTus(req, res, path)) !== false) return;
  }
  const token = sessionOf(req.headers.authorization);
  const signedIn = () => {
    if (token === null || erased.has(token)) {
      problem(res, 401, 'Unauthorized');
      return null;
    }
    if (!hearts.has(token)) hearts.set(token, new Map());
    return hearts.get(token);
  };

  // Erasure (M2 plan PR 11): the account is gone, and the session's token gets 401 from now on.
  if (path === '/v1/account' && req.method === 'DELETE') {
    if (!signedIn()) return;
    erased.add(token);
    if (shareSession(token).eraseThenFail) {
      return problem(res, 500, 'Internal Server Error');
    }
    res.writeHead(202, { 'cache-control': 'no-store' });
    return res.end();
  }
  if (path === '/v1/account' && req.method === 'GET') {
    if (!signedIn()) return;
    // Plan 4e: where the session stands with the terms, the testimony consent and the sharing
    // principles; `admin…` sessions are Admins.
    const s = shareSession(token);
    return cached(req, res, {
      ...ACCOUNT,
      role: roleOf(token),
      termsOfUse: agreementState(s.terms, 'terms-of-use'),
      testimonyConsent: agreementState(s.testimony, 'testimony-consent'),
      sharingPrinciples: agreementState(s.principles, 'sharing-principles'),
    });
  }
  // Agree (plan 4e): the version the page showed, accepted only if it's still the latest.
  const agree = /^\/v1\/account\/agreements\/([^/]+)$/.exec(path);
  if (agree && req.method === 'POST') {
    if (!signedIn()) return;
    const s = shareSession(token);
    const document = agree[1];
    const key = {
      'terms-of-use': 'terms',
      'testimony-consent': 'testimony',
      'sharing-principles': 'principles',
    }[document];
    if (!key) return problem(res, 404, 'Not found', 'not_found');
    const body = await readJson(req);
    if (
      !body ||
      typeof body !== 'object' ||
      Object.keys(body).some((k) => k !== 'version') ||
      !Number.isInteger(body.version) ||
      body.version < 0
    )
      return problem(res, 400, 'Bad request', 'validation_failed');
    s.agreeRequests.push({ document, version: body.version });
    if (s.staleOnce.delete(document) || body.version !== LATEST[document])
      return problem(res, 409, 'Conflict', 'agreement_version_changed');
    if (s[key]?.version !== body.version)
      s[key] = { version: body.version, agreedAt: new Date().toISOString() };
    return send(res, 200, agreementState(s[key], document));
  }
  const admin = /^\/v1\/admin\/legal-documents\/([^/]+)\/(versions)$/.exec(
    path,
  );
  if (admin && (req.method === 'GET' || req.method === 'POST')) {
    if (!signedIn()) return;
    if (!token.startsWith('admin'))
      return problem(res, 403, 'Forbidden', 'role_required');
    const [, document, what] = admin;
    if (!(document in LEGAL_VERSIONS))
      return problem(res, 404, 'Not found', 'not_found');
    if (what === 'versions' && req.method === 'POST')
      return publishDocument(req, res, token, document);
    if (what === 'versions')
      return cached(req, res, listOf(document, versionsFor(token, document)));
    return problem(res, 404, 'Not found', 'not_found');
  }
  if (
    path === '/v1/admin/submission-settings' &&
    (req.method === 'GET' || req.method === 'PUT')
  ) {
    if (!signedIn()) return;
    if (!token.startsWith('admin'))
      return problem(res, 403, 'Forbidden', 'role_required');
    return req.method === 'GET'
      ? sendSettings(req, res, token)
      : saveSettings(req, res, token);
  }
  if (
    path === '/v1/admin/themes' &&
    (req.method === 'GET' || req.method === 'PUT')
  ) {
    if (!signedIn()) return;
    if (!token.startsWith('admin'))
      return problem(res, 403, 'Forbidden', 'role_required');
    return req.method === 'GET'
      ? sendAdminThemes(res, token)
      : saveAdminThemes(req, res, token);
  }
  if (path === '/v1/admin/staff' && req.method === 'GET') {
    if (!signedIn()) return;
    if (!token.startsWith('admin') && !token.startsWith('moderator'))
      return problem(res, 403, 'Forbidden', 'role_required');
    return sendJson(
      res,
      200,
      { data: staffFor(token) },
      { 'cache-control': 'private, no-store' },
    );
  }
  if (path === '/v1/admin/block-list' && req.method === 'GET') {
    if (!signedIn()) return;
    if (!token.startsWith('admin'))
      return problem(res, 403, 'Forbidden', 'role_required');
    return sendJson(res, 200, blocksFor(token), {
      'cache-control': 'private, no-store',
    });
  }
  const blocked = /^\/v1\/admin\/block-list\/(emails|ips)\/([^/]+)$/.exec(path);
  if (
    blocked &&
    (req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE')
  ) {
    if (!signedIn()) return;
    if (!token.startsWith('admin'))
      return problem(res, 403, 'Forbidden', 'role_required');
    return changeBlocks(req, res, token, blocked[1], blocked[2]);
  }
  const staffMember = /^\/v1\/admin\/staff\/([^/]+)$/.exec(path);
  if (staffMember && (req.method === 'PUT' || req.method === 'DELETE')) {
    if (!signedIn()) return;
    if (!token.startsWith('admin'))
      return problem(res, 403, 'Forbidden', 'role_required');
    return changeStaff(req, res, token, staffMember[1]);
  }
  if (
    path.startsWith('/v1/admin/rating') ||
    (path.endsWith('/ai-check') && hasAiAdmin(token))
  ) {
    if (!signedIn()) return;
    const stories = moderationFor(token);
    const answered = await aiAdmin(req, res, url, token, roleOf(token), {
      cached,
      send,
      problem,
      invalid,
      readJson,
      knows: (id) => (stories.get(id)?.statusLog.length ?? 0) > 0,
    });
    if (answered !== false) return;
  }
  if (path === '/v1/moderation/stories' && req.method === 'GET') {
    if (!signedIn()) return;
    if (roleOf(token) === 'User')
      return problem(res, 403, 'Forbidden', 'role_required');
    return sendList(req, res, url, token);
  }
  const reviewed = /^\/v1\/moderation\/stories\/([^/]+)$/.exec(path);
  if (reviewed && req.method === 'DELETE') {
    if (!signedIn()) return;
    return deleteModerated(res, token, decodeURIComponent(reviewed[1]));
  }
  if (reviewed && req.method === 'GET') {
    if (!signedIn()) return;
    if (roleOf(token) === 'User')
      return problem(res, 403, 'Forbidden', 'role_required');
    const story = moderated(token, decodeURIComponent(reviewed[1]));
    if (!story) return problem(res, 404, 'Not found', 'not_found');
    // Block list: an Admin sees what the story was sent with, and whether
    // the session's block list has it.
    const admin = roleOf(token) === 'Admin';
    const senderIp = admin ? (SENDER_IP[story.id] ?? null) : null;
    const senderEmail = admin ? (SENDER_EMAIL[story.id] ?? null) : null;
    const blocks = admin ? blocksFor(token) : { emails: [], ips: [] };
    return cached(req, res, {
      ...story,
      senderIp,
      senderIpBlocked: senderIp
        ? blocks.ips.some((b) => b.ip === senderIp)
        : null,
      senderEmail,
      senderEmailBlocked: senderEmail
        ? blocks.emails.some((b) => b.email === senderEmail)
        : null,
      socialMediaSharingConsent: admin
        ? (SHARING_CONSENT[story.id] ?? null)
        : null,
      statusLog: story.statusLog.map((e) => ({
        unusableReason: null,
        ...e,
        staffEmail:
          e.actor === 'moderator'
            ? (e.staffEmail ?? 'e2e-moderator@heisreal.today')
            : null,
      })),
    });
  }
  if (path === '/v1/admin/ai-check' && req.method === 'GET') {
    if (!signedIn()) return;
    if (roleOf(token) === 'User')
      return problem(res, 403, 'Forbidden', 'role_required');
    return cached(req, res, adminAiSwitchOf(token) ?? aiSwitchOf(token));
  }
  const again = /^\/v1\/moderation\/stories\/([^/]+)\/ai-check$/.exec(path);
  if (again && req.method === 'POST') {
    if (!signedIn()) return;
    if (roleOf(token) === 'User')
      return problem(res, 403, 'Forbidden', 'role_required');
    const story = moderationFor(token).get(decodeURIComponent(again[1]));
    if (!story || story.statusLog.length === 0)
      return problem(res, 404, 'Not found', 'not_found');
    const { ratingId, code, detail } = checkAgain(token, story);
    return ratingId
      ? send(res, 202, { ratingId })
      : problem(res, 409, 'Conflict', code, detail);
  }
  const decision =
    /^\/v1\/moderation\/stories\/([^/]+)\/(approve|request-changes|reject|hide|show|return-to-queue)$/.exec(
      path,
    );
  if (decision && req.method === 'POST') {
    if (!signedIn()) return;
    if (roleOf(token) === 'User')
      return problem(res, 403, 'Forbidden', 'role_required');
    return decideStory(
      req,
      res,
      token,
      decodeURIComponent(decision[1]),
      decision[2],
    );
  }
  if (path === '/v1/account/favourites' && req.method === 'GET') {
    const mine = signedIn();
    if (!mine) return;
    return listFavourites(req, res, url, mine);
  }
  // Download my data (M2 plan PR 12). A session starting `export-fails` gets the 503 that
  // api-user answers when Clerk can't be read.
  if (path === '/v1/account/export' && req.method === 'GET') {
    const mine = signedIn();
    if (!mine) return;
    if (token.startsWith('export-fails'))
      return problem(res, 503, 'Service unavailable', 'export_unavailable');
    return sendJson(
      res,
      200,
      myDataOf(
        shareSession(token),
        token,
        mine,
        personOf(req.headers.authorization),
      ),
      {
        'cache-control': 'private, no-store',
        'content-disposition': `attachment; filename="he-is-real-my-data-${new Date().toISOString().slice(0, 10)}.json"`,
      },
    );
  }
  const one = /^\/v1\/account\/favourites\/([^/]+)$/.exec(path);
  if (one && (req.method === 'PUT' || req.method === 'DELETE')) {
    const mine = signedIn();
    if (!mine) return;
    const id = decodeURIComponent(one[1]);
    if (req.method === 'DELETE') {
      mine.delete(id);
      res.writeHead(204);
      return res.end();
    }
    // Plan 4e: a heart needs the latest terms of use (the database's rule).
    if (!termsUpToDate(shareSession(token)))
      return problem(res, 403, 'Forbidden', 'terms_agreement_required');
    if (!ID.test(id) || !(await publicCards()).has(id))
      return problem(res, 404, 'Not found', 'story_not_found');
    if (!mine.has(id)) mine.set(id, ++clock);
    res.writeHead(204);
    return res.end();
  }
  if (token !== null) {
    const handled = await handleShare(req, res, path, url, shareSession(token));
    if (handled !== false) return;
  }
  return problem(res, 404, 'Not found');
}

// A client that drops its connection part-way (a test ending, the browser cancelling) ends that
// one request: its body read fails or the response can't be written, and the request is closed
// instead of the error taking the whole stub down for every later test. The stub never ends an idle
// connection itself: ending one as a test sends its next request on it fails that request with
// "socket hang up" (stub-disconnect.e2e.ts).
createServer({ keepAliveTimeout: 0 }, (req, res) => {
  req.on('error', () => res.destroy());
  res.on('error', () => res.destroy());
  handle(req, res).catch(() => res.destroy());
}).listen(port, '127.0.0.1');
