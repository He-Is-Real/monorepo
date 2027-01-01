# API conventions

How the APIs are shaped and built. The contracts in [`libs/contracts/openapi`](../libs/contracts)
are the source of truth: change the spec in the same PR as the code. The reasoning behind
each rule is in `project/context/research/m0-schema-consent-decisions.html` (decision numbers in
brackets).

## Services and who calls them

| Service           | Serves                                                                                                                                                                                                      | Auth                                | In the database                            |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------ |
| `api-public-read` | Anonymous public queries: published stories, themes, the four legal texts (terms of use, testimony consent, sharing consent, privacy notice), the sharing principles and the Get ready texts, every version | None                                | Its own login; sees only public tables     |
| `api-user`        | **Everything that needs to know who you are**: own stories, account, agreements, favourites, feed, and the person's commands; Clerk and Stripe webhooks                                                     | Clerk JWT (webhooks: signature)     | Runs as the person, with their Clerk token |
| `api-admin`       | Moderation, the staff list and roles, themes, saving new versions of the four legal texts (plan 4e), the sharing principles and the Get ready texts                                                         | Clerk JWT, role Moderator or higher | Its own login                              |

- **Anything personal goes to `api-user`; anything public goes to `api-public-read`.**
  `api-public-read` has no auth code at all.
- **`web` calls only `api-public-read`, and only on the server, to prerender** pages for crawlers,
  share cards and a fast first load. It never calls `api-user` or `api-admin`, and holds no
  database access or user tokens. Its one secret is the website key (rate limits, below).
- **web's server never reads, logs, stores or forwards the visitor's cookies or tokens (D32),
  with one named check, used twice (LGG-1, PH2):** the proxy looks at whether Clerk's `__client_uat` cookie, or
  its suffixed copy `__client_uat_<suffix>`, holds a sign-in time (present and not `0`), and writes
  `user.signed_in` yes or no on each page event (`apps/web/src/lib/signed-in.ts`). It never logs,
  stores or forwards the value, and reads no other cookie, the session cookie included. Lint allows
  only those two names, by name, in that one file (`apps/web/eslint.config.mjs`). The header asks the
  same function which empty room to hold on phones until the browser knows who is looking (PH2,
  `apps/web/src/lib/signed-in-hint.ts`). The flag is a hint for a chart and for that room, never for
  access: anyone can send the cookie.
- **web passes nothing from the visitor to `api-public-read`, with one named exception (LG-16):**
  the page's trace context, as the W3C `traceparent` header only (no `tracestate`), so one page
  visit is one timeline in Axiom. web builds it from its own span's ids
  (`apps/web/src/lib/trace-context.ts`), never by copying a request header. Cookies, the address,
  the user agent and search words in headers are never forwarded (`trace-context.spec.ts` fails if
  any reader sends a header beyond `accept`, `x-website-key` and `traceparent`).
  `api-public-read` continues only a well-formed `traceparent` (version `00` to `fe`, non-zero
  32-hex trace id and 16-hex parent): anything else starts a new trace, and the header's value is
  never logged.
- **The browser calls `api-user` and `api-admin` directly** with the Clerk token. Signed-in
  pages are browser-side components. Each API allows CORS from the `web` origin only.
- **web's one client for api-user is `apps/web/src/lib/api-user.ts`, browser only**. It asks
  Clerk's `getToken()` on every call and sends the token in `Authorization` (no cookies), builds
  `If-Match` from a resource's `version` and takes the caller's `Idempotency-Key` (keep the key
  and reuse it when retrying the same command), and turns every non-2xx answer into an
  `ApiUserProblem` carrying the RFC 9457 problem (`status`, `code`, `detail`, `errors`). A network
  failure or timeout is `ApiUserUnavailable`; no session means no request (`NotSignedIn`). It is
  the only file web's header lint guardrail lets build request headers and read response headers
  (`apps/web/README.md`). web's server only hands it api-user's address (`API_USER_URL`).
- **How `412` and `428` surface:** `412` is a `StaleVersion`: the resource changed since the page
  read it. Stop saving and ask the person to reload (REQ-SAV-001): nothing is merged or
  overwritten. The one exception, on a person's own story: when a fresh read shows nothing
  they wrote, chose or saw changed (only processing moved the version on), the write goes again
  at the new version, once. `428` means our code forgot `If-Match`: a bug, logged in the
  browser console, never shown to the person as their mistake.
- **Hearts (M2):** web's browser asks `GET /v1/account/favourites?storyId=…` once for a page of
  cards ("which of these are mine?", up to 50 ids), so web's server never needs to know who is
  looking. Hearts are private: no route answers anyone's hearts but the caller's, and no
  route gives counts. Signed out, hearts stay in the browser (Joel, 2026-10-28); their cards
  come from api-public-read's anonymous `GET /v1/stories?id=…` (up to 50 ids), through web's
  server like every other card.
- **Moderation (M3):** the browser's staff pages call api-admin's `GET /v1/moderation/stories`
  (the moderators' list: `state` (`processing`: waiting, but not approvable yet; `all`: every state's together), `q`, `format`, `theme`, `sort`, pages; drafts never sent Admin only) and
  `GET /v1/moderation/stories/{id}` (Moderator and up; a draft never sent Admin only). The review answer signs the story's
  player and picture for one hour from that answer (M3 plan concern C6), so it carries a weak
  `ETag` of the answer itself, not the story's version. Its decisions (POST
  `/v1/moderation/stories/{id}/approve`, `request-changes`, `reject`, `hide`, `show`,
  `return-to-queue`) take the
  answer's `reviewTag` in `If-Match` instead of a version: it stands for the story's
  newest status entry and the files the page showed, so background work that only bumps the
  version doesn't refuse a decision. An Admin's Delete (`DELETE /v1/moderation/stories/{id}`)
  takes no `If-Match` (Joel 2026-11-14): it deletes the story as it is now. It names nobody: no account id, and no user id on its status
  log.
- **The account bootstrap:** web's header calls `GET /v1/account` once each time a page loads
  signed in. The first call creates the person's `user` row (so staff can use `api-admin`), and
  `termsOfUse`, `testimonyConsent` and `sharingPrinciples` say which version the person agreed to and
  whether it is the latest (plan 4e, SP1): not on the latest terms, the header takes them to the terms step. Its failure
  blocks nothing.
- Services never call each other. Async work goes out as CloudEvents on Pub/Sub to the worker
  tier; the job payloads are in `worker.yaml`.
- This phase every service is reached at its generated `*.run.app` URL; no subdomains.

## CQRS-lite

- **Commands** (`api-user`, `api-admin`): one handler per intent (`SubmitStory`, `ApproveStory`,
  …). It validates, enforces the aggregate's rules, and writes in **one transaction**. A story's
  status changes by adding an entry to its status log, which moves the story's pointer in the
  same write. There is no audit log (Joel, 2026-11-05): a
  changeable setting names who changed it last (`changedBy`), and a legal text version who
  published it (`publishedBy`).
- **Queries**: query handlers with no side effects.
- A person sees their own change immediately: the client re-queries, and what it reads is already
  current. There is no eventual consistency to handle in `web`.
- No event store or event sourcing.
- Test every command against what it changes, on a real database.

## Public reads: one story table

- **There is one `story` table** (database review 2, Joel 2026-11-04/05). The public reads
  the same table as everyone else, and the database's rules decide what it sees: an approved
  story (its current status entry says `approved`), and only its published fields (slug,
  title, body, byline, themes, playback fields, the publish date on its current
  approved status entry). Never the submitter, consent, raw
  transcript, moderation data or quality signal, which only the owner and the services that need
  them can read ([db-permissions.md](db-permissions.md)).
- Approving publishes it, Edit or a hide takes it off at once, and erasure (which is how a
  person withdraws their consent) deletes it with its status log: one write each, nothing to
  copy. Theme renames need nothing (themes are fetched by reference); deleting a theme
  removes it from every story in the same transaction (`theme_delete` event).
- **Anonymous queries read only published stories** (and reference data: `theme`,
  `themeCategory` and the versions of the four legal texts, the sharing principles and the Get ready texts), and ask for approved stories themselves
  too. Personal queries read the person's own rows, as the person. Moderation and the
  Admins' story view read `story` on `api-admin`.
- `story` and `storyStatusLog` hold Art 9 data: they are on the erasure checklist.

## Commands and CRUD

| Kind                                                | Style                                                                                                                                                                       |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plain resource (no lifecycle, no side effects)      | CRUD: `POST` creates, `GET`, `PATCH` with JSON Merge Patch (`application/merge-patch+json`) on editable fields only, `DELETE`. Relationships use idempotent `PUT`/`DELETE`. |
| State change (lifecycle, side effects, permissions) | One named command per intent: `POST /v1/<resource>/{id}/<verb>`. **Never `PATCH` a status.**                                                                                |

**What a command returns:** `{ id, version }` and nothing else about the resource. Creates answer `201`
with `Location` (when the resource can be read); work that continues asynchronously (erasure)
answers `202`. `version` is `null` only where the target has none (what Clerk holds: roles and
account settings). There are two exceptions. `/upload-url` also returns short-lived upload
credentials. The AI check's commands that ask for ratings answer what the page waits on instead
(Joel 2027-01-01, AICB-1): the id of the rating to come, or a test's start time and how many stories
it covers.

**Naming rules:**

- Collections are plural nouns (`/stories`, `/themes`, `/concerns`); the method says
  what happens. Singletons are singular (`/account`, `/feed`).
- A verb only as the last segment of a state-changing `POST` that isn't create/replace/delete:
  `/submit`, `/edit`, `/approve`, `/reject`, `/request-changes`, `/publish`. Never a verb in a `GET`, never `/getStories`.
- The person's relationships live under `/account` by the related item's ID, with `PUT`/`DELETE`:
  `/account/favourites/{storyId}`, `/account/helped/{storyId}`.
- kebab-case path segments, camelCase JSON, opaque IDs. Keep `/{id}/verb` (Google's `/{id}:verb`
  clashes with Express route parameters).

## Concurrency and idempotency

- **Versions:** every aggregate (story) has a `version`
  integer, +1 on every command. Themes have one version for the whole set
  (`themeCatalog:current`), not one per theme: `PUT /v1/admin/themes` (`SaveThemes`) sends the
  finished picture with `If-Match` on it (`412`: "Someone else changed themes. Reload to see their
  changes"). A query for one resource returns it as a strong
  `ETag: "<version>"`.
- **Collections** (lists, pages, composite views such as the account) and resources without a
  database version (the account) return a **weak, representation-based `ETag`** (`W/"<hash>"`).
  It is only for `If-None-Match`/`304`; to modify an item, use that item's `version`.
- **Public reads that embed other resources** (api-public-read's story, with its themes by
  reference) return a **strong hash of the response body** (`RepresentationETag`), not the
  version: renaming a theme changes the story's JSON but not its version (#45 review). Public reads
  take no commands, so nothing sends these back in `If-Match`.
- **`If-Match` is required on commands that modify an existing resource.** Wrong version → `412`
  (re-read and retry); missing → `428`. This covers the real race: a submitter editing while a
  moderator approves.
- **Exceptions to `If-Match`**, each because there is no version to match, or nothing a stale
  client could overwrite:
  - `PATCH /v1/account` (not built in M2: no notification settings until emails):
    account settings (`notificationPrefs`) would live in Clerk `privateMetadata`, written by
    `api-user` through Clerk's Backend API, and nothing is stored in SurrealDB. They are
    single-owner settings, so the last write wins. `version` is `null`.
  - `PUT`/`DELETE /v1/admin/staff/{email}` (the Staff page): the role lives in Clerk.
  - `POST /v1/account/agreements/{agreement}`: the body names the version agreed to, and the
    database refuses one that is no longer the latest (`409 agreement_version_changed`); agreeing
    again to the same version changes nothing. No `Idempotency-Key` either.
  - `POST /v1/admin/legal-documents/{document}/versions`: the body names the version it saves as;
    the database refuses anything but the next number (`409 document_changed`).
  - `POST /v1/admin/rating-configs`: the same (`409 configuration_changed`). A draft has no number: one with
    the same words as the Admin's newest draft answers that draft.
  - `DELETE /v1/account` (`EraseAccount`): erasure must always succeed, whatever the person's
    data looks like at that moment, and there is no single version across everything it deletes.
  - `PUT`/`DELETE /v1/account/favourites/{storyId}` and `/v1/account/helped/{storyId}`: unversioned
    relationships that either exist or don't. The methods are idempotent, and repeating one gives the
    same result, so there is no lost update to prevent.
  - `PATCH /v1/admin/block-list/emails/{email}` and `/ips/{ip}` (a block-list entry's note;
    Joel 2026-11-22): an entry has no version, so the later save wins, and nothing records who
    changed it. `version` is `null`.
- **`Idempotency-Key` is required on non-idempotent `POST`s:** create draft, submit, request an
  upload (its `uploadLog` row counts against the person's upload limits), concerns, and donations later. The `idempotencyKey` table stores key + user +
  request hash + the `{ id, version }` response for 24 hours (pruned nightly). A retry with the same
  body replays the stored response; the same key with a different body → `422`; no key → `400`.
- Not needed on idempotent methods (`PUT`, `DELETE`) or on creates with a natural key (a legal
  text's next version, an AI check configuration's), where a repeat gets `409`. Nor where a second
  press is meant to do it again: asking the AI check for one more rating.
- **Webhooks** deduplicate on the provider's event ID (`svix-id`, Stripe `event.id`) in the same
  table, and acknowledge duplicates without applying them again.

## HTTP conventions

- **Versioning:** every path starts with `/v1`, except `/health`. It matters from M8, when embedded
  widgets on church websites can't be updated in lockstep.
- **Errors:** RFC 9457 `application/problem+json`: `type`, `title`, `status`, `detail`, plus our
  `code` and `errors[]` (`pointer`, `message`) for field errors. **Never echo testimony text or other
  personal data in an error.**
  The one exception is api-admin's `cause`: why a request failed, in the log's words, sent only when the
  role guard has already let the request through to a route for Moderators or higher
  (`apps/api-admin/src/app/staff-problem.filter.ts`). `clean-cause.ts` takes secrets out of it, and an
  unforeseen error's may, rarely, name personal data. On a route whose body is never logged
  (`bodyNeverLogged` in `wideEvents`), it is the error's type and code only. The shared `ProblemFilter` sends none.

  | Status | When                                                                                                                                                     |
  | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | 400    | Malformed or invalid request; missing `Idempotency-Key`                                                                                                  |
  | 401    | Missing or invalid Clerk token                                                                                                                           |
  | 403    | Role or ownership check failed, or the person must agree first (`terms_agreement_required`, `testimony_consent_required`, `sharing_principles_required`) |
  | 404    | Not found, or not visible to the caller                                                                                                                  |
  | 409    | The resource's state doesn't allow it (not a draft, locked, in use; `agreement_version_changed`, `document_changed`)                                     |
  | 412    | `If-Match` doesn't match the current version                                                                                                             |
  | 422    | `Idempotency-Key` reused with a different body                                                                                                           |
  | 428    | `If-Match` missing                                                                                                                                       |
  | 5XX    | The service couldn't answer (e.g. the database is down): a bare `title` and `status`, never the cause (`ServerError`), except to staff (below)           |
  | 503    | `service_restarting`: the database is restarting (Spot). `Retry-After` and `retryAfterSeconds` say when to try again (`ServiceRestarting`)               |

  Contracts list every status an operation can answer, `5XX` included: api-public-read's
  integration tests and web's e2e stub are checked against the contract (`@heisreal/contracts/testing`).

- **Rate limits (Joel 2026-11-21; rules in
  `docs/product/behaviour/rate-limits.md`):** express-rate-limit, set up once in `libs/http` (`RateLimitModule`, the groups and
  numbers in `limits.ts`) and attached to each API's controllers in its app module. **A limited
  caller gets exactly the generic `5XX` (`ServerError`): `500`, the same body
  (`{"type":"about:blank","title":"Internal server error","status":500}`), the same headers
  (`no-store`), deliberately indistinguishable from any unexpected failure of a caller who isn't signed-in staff**: no `429`, no
  `RateLimit-*`, `X-RateLimit-*` or `Retry-After` header, no code or wording of its own. The
  caller is its address (Express trusts exactly one proxy hop, Google's front end; IPv6 by /56).
  web's server sends api-public-read the website key in `X-Website-Key` (a private header, not
  for other callers); with the right key, its calls share the `website` allowance; a missing or
  wrong key is an ordinary caller. api-admin limits only requests it refuses for sign-in:
  `RateLimits.refusals` counts a request with no sign-in as it arrives (taken back if its body is
  refused, `400` or `413`, before sign-in is checked), and any other once it ends, if it was
  answered `401`, or `403` to a caller who isn't staff (or the caller hung up and isn't staff); an address over the limit is refused before sign-in is checked. Signed-in staff
  are never counted. worker-enrol counts each address in `enrolments`. api-user's Clerk and Bunny
  webhooks share one count per address, `webhooks` (REQ-LIM-018); a notice over it gets the generic
  `500` before its signature is checked, and the sender retries it later. **Every limit runs before
  the request body is read**: the APIs are made with `API_OPTIONS` (`bodyParser: false`) and
  apply `RateLimits.bodyParsers()` (options given to `RateLimitModule.forRoot`) in their app
  module after the limiters, for every route
  (api-user's keep the raw body for the webhook signatures; api-admin's read larger JSON and JSON
  Merge Patch); worker-enrol adds its parsers after its limiter (`configure.ts`). So an address
  over its limit gets the generic `500` whatever body it sends, never a `400` or `413`. **Every
  group has `refusalLog: 'first'`**, the website's included (REQ-LIM-021): an address's
  first refused request in each window is logged (its wide event with `rate_limit.group` and
  `outcome: "rate_limited"`, without `client.ip`; an API reads that one request's body with its
  own parsers first, so the line shows what the caller was attempting, and a body they refuse is left out;
  the website's line has the method and path, as every page's does), and the rest are withheld
  unread: no line, no span.
- **IDs and slugs:** public queries use the slug (`GET /v1/stories/{slug}`); commands and admin
  routes use the ID.
- **Pagination:** cursors only. `?limit=&cursor=` → `{ data, nextCursor }`, `nextCursor: null` on
  the last page. No total counts, and no engagement metrics anywhere public.
- **Fields:** camelCase, RFC 3339 UTC timestamps, opaque IDs (record IDs without the table prefix;
  clients never parse them).
- **Caching:** api-public-read answers a repeated public query from its own memory for up to 30
  seconds (per running copy, at most 500 answers, no timers: `public-cache.ts`). Public
  queries send `Cache-Control: no-store` until shared caching is turned on
  (`PUBLIC_RESPONSE_CACHING=on` on api-public-read; never in dev; decided at Go live), then
  `public, max-age=N`, N being the seconds the answer has left of its 30 (counted from when the
  database was asked; `no-store` when none is left), with no
  `stale-while-revalidate`: a public answer is never more than 30 seconds old in total (a `304`
  says the same). The one exception: while the database is restarting, api-public-read answers
  with the copy it kept (up to 30 minutes old, cache B) instead of `503 service_restarting`, sent
  `Cache-Control: no-store` so nothing else keeps it. web fetches story data `no-store` too;
  personal and admin queries send `Cache-Control: private, no-store`. **Every query** returns an
  `ETag` (weak for collections, see above), accepts `If-None-Match`, and answers `304` with the same
  validator the `200` would carry (RFC 9110 §15.4.5).

## Agree first: the database's rule (plan 4e)

Joel's Q2 (2026-11-01): the database, not the routes, enforces "agree first"; routes carry no
consent decorators or guard.

- A person agrees in their own session to the latest version of the terms of use (before using
  their account; it includes being 18 or over), and of the testimony consent and the sharing
  principles (before their first story, and again before the next one when a newer version is saved). `POST
/v1/account/agreements/{agreement}` with `{ version }`: the page sends the version it showed.
  The social media sharing consent is optional, per story, and travels with the submission
  (`POST /v1/stories/{id}/submit`, `{ socialMediaSharingConsent: { version } }`); it can't be
  withdrawn. Nobody agrees to the privacy notice: it is linked beside every box.
- The database refuses the person's own writes until they have agreed, and its message starts
  with a code the API turns into a problem:

  | The person's write                                                          | Needs                                                             | Refused as                                                                                    |
  | --------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
  | Create, edit or submit a story; request an upload URL (`api-user`)          | The latest terms of use, testimony consent and sharing principles | `403 terms_agreement_required` / `testimony_consent_required` / `sharing_principles_required` |
  | Heart a story, `PUT /v1/account/favourites/{storyId}`                       | The latest terms of use                                           | `403 terms_agreement_required`                                                                |
  | Edit a story (start editing), delete a story or a heart, delete the account | Nothing                                                           |                                                                                               |
  | Agree, or tick sharing, on a version that is no longer the latest           | (refused)                                                         | `409 agreement_version_changed`: the page shows what changed                                  |

- Approving (`api-admin`) and publishing need the submitter's testimony consent, any version: an
  older one still covers the stories it was given for. Neither needs the sharing principles.
- Request bodies carry only the version a page showed, never a consent decision for someone else:
  only the person's own session can set their agreements, and only to the latest version, with the
  database's time. Deleting the account is the withdrawal: their agreements go with it.
- The other codes (`agreement_not_own`, `agreement_time`, `agreement_kept`, `legal_version_kept`)
  mean a programming error: `500`.

## Writing to the database

- A person's own commands run in a database session **as that person**, opened with their Clerk
  token, so the database enforces ownership. Admin commands run as `api-admin`'s login. In code:
  `PersonSessions.run(request, ({ session, user }) => …)` (`libs/auth`), built on
  `withPersonSession` (`libs/database`). Work that waits on Bunny, or reads everything a person
  has, passes `'slow'` as the third argument (`PERSON_WORK`): the session then always opens on a
  fresh pass from Clerk, and its retries pass `PersonContext.deadline` to
  `runIdempotent` so they stop well inside that session, since surrealdb.js ends a session when
  its token expires (#164). Who the caller is comes from a `PersonAuthenticator`
  (`ClerkAuthenticator` in `libs/auth`).
- `Idempotency-Key`: `runIdempotent` (`libs/database`) writes the key, the request hash and the
  stored `{ id, version }` **in the same transaction as the command**, in the session the command
  runs in (a person may create and read only their own `api-user` keys). Either both commit or
  neither: a retry after a lost response replays, and of two requests racing with one key exactly one
  applies; the other replays its response, or gets `422` if its body differs. There is no "in flight"
  state to report, so no `409` for it.
- **A write the database permissions deny returns an empty result, not an error.** Every command
  handler must check that it really wrote the row(s) it meant to, and fail loudly otherwise (log it,
  and never answer `2xx`). The helper for this check is `requireWritten` in `libs/database`, with
  `runQuery` (root-cause errors) and `retryOnConflict` (retryable fence conflicts).

## Spec extensions

| Extension         | Meaning                                           |
| ----------------- | ------------------------------------------------- |
| `x-required-role` | Minimum Clerk role (`User`, `Moderator`, `Admin`) |

`pnpm nx run contracts:lint-openapi` lints the specs (Redocly, recommended-strict); it also runs as
part of `lint`, so CI checks it on every PR that touches them.
