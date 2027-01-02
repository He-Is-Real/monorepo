'use client';

/**
 * web's one client for api-user: **browser only**. The browser calls api-user
 * directly with the person's Clerk session token; web's server never does, and never sees the
 * token. `'use client'` and the check in `apiUser()` keep it out of server code (a server
 * component can't call these functions), and apps/web/eslint.config.mjs lets only this file
 * build request headers and read response headers (the reviewed carve-out in web's header guardrail;
 * apps/web/README.md).
 *
 * - **A fresh token on every call:** `getToken()` (Clerk's, from `useAuth()`) is asked each
 *   time; Clerk caches and renews it (it lives 60 s). No token, no request ({@link NotSignedIn}).
 * - **Errors are RFC 9457 problems** (libs/contracts/README.md): any answer that isn't 2xx
 *   or 304 throws an {@link ApiUserProblem} with the problem's `status`, `code`, `detail` and
 *   field `errors`. A network failure or timeout throws {@link ApiUserUnavailable}, and so does a
 *   success whose body can't be read or parsed: either way the outcome is unknown.
 * - **`503 service_restarting` means the database is restarting** (SurrealDB on Spot): it's
 *   thrown like any problem, so the caller keeps what the person typed, and reported to
 *   `RestartingNotice`, which says when to try again. The next successful answer clears it.
 * - **412 means the resource changed since it was read** ({@link StaleVersion}): stop saving
 *   and ask the person to reload (REQ-SAV-001); nothing is merged or overwritten. A person's
 *   own draft first reads the story once: if only processing moved it on, it saves again
 *   (KC-24, `useDraft`'s `whenStale`). **428 means we forgot `If-Match`**, a bug in our code, never the person's.
 * - Commands that modify an existing resource send `If-Match` with its `version`
 *   ({@link ifMatch}); non-idempotent `POST`s send an `Idempotency-Key`
 *   ({@link newIdempotencyKey}), kept and reused when retrying the same command.
 * - **One reference per call (Joel 22–24 Nov 2026):** each call makes a UUID v7 and
 *   sends it as the W3C `traceparent` trace id, so the API's wide event has it as `ref`. Its
 *   errors carry it (`reference`) for the "Reference:" line under the message; a call that got no
 *   answer is reported, by that reference, once the page can reach us again (`error-reports.ts`).
 * - **api-admin too:** staff pages (`/admin/consent`) call api-admin with this same client at
 *   api-admin's origin (`API_ADMIN_URL`): the same token, the same rules.
 */

import {
  clearRestarting,
  reportRestarting,
} from '@/components/restarting/restarting-message';
import { flushErrorReports, reportNoAnswer } from './error-reports';
import { newReference, traceparent } from './reference';
import { restartingSeconds } from './restarting';
import { problemText } from './try-again-later';

/** Clerk's `getToken()`: the current session token, or null when signed out. */
export type GetToken = () => Promise<string | null>;

/** The contract's `Problem` (libs/contracts/openapi/components.yaml). */
export interface Problem {
  type: string;
  title: string;
  status: number;
  detail?: string;
  /** api-admin only, to signed-in staff: why it failed. Shown on staff pages only. */
  cause?: string;
  code?: string;
  errors?: { pointer: string; code?: string; message: string }[];
}

/** The contract's `Account`: the bootstrap `GET /v1/account` answers. */
export interface Account {
  id: string;
  version: null;
  role: 'Viewer' | 'User' | 'Moderator' | 'Admin';
  createdAt: string;
  /** Plan 4e: the terms of use, agreed before the account can be used (they say 18 or over). */
  termsOfUse: AgreementState;
  /** Plan 4e: the testimony consent, agreed before the first story and again for a newer one. */
  testimonyConsent: AgreementState;
  /**
   * SP1: the sharing principles, agreed beside the testimony consent. Absent for the few minutes of
   * a release before api-user and the database have them (WORK-033): then nothing asks for them.
   */
  sharingPrinciples?: AgreementState;
}

/** The contract's `Agreement`: a version someone agreed to, and when (the database's time). */
export interface Agreement {
  version: number;
  agreedAt: string;
}

/**
 * The contract's `AgreementState`: `agreed` is null until the first agreement; `upToDate` is
 * whether that's the latest version.
 */
export interface AgreementState {
  agreed: Agreement | null;
  latestVersion: number;
  upToDate: boolean;
}

/** api-user answered with an error (anything but 2xx and 304). */
export class ApiUserProblem extends Error {
  /**
   * `restartingSeconds`: set on a `503 service_restarting` (the database is restarting): when to
   * try again, from `retryAfterSeconds` or `Retry-After`.
   */
  constructor(
    readonly problem: Problem,
    readonly restartingSeconds?: number,
    /** The call's reference (its trace id), shown under the message. */
    readonly reference?: string,
  ) {
    super(
      `api-user answered ${problem.status}${problem.code ? ` ${problem.code}` : ''}`,
    );
    this.name = 'ApiUserProblem';
  }
  get status(): number {
    return this.problem.status;
  }
  get code(): string | undefined {
    return this.problem.code;
  }
}

/** 412: `If-Match` didn't match, so the resource changed since it was read. */
export class StaleVersion extends ApiUserProblem {
  override name = 'StaleVersion';
}

/** api-user couldn't be reached (network, CORS or a timeout). */
export class ApiUserUnavailable extends Error {
  override name = 'ApiUserUnavailable';
  constructor(
    message: string,
    /** The call's reference (its trace id), shown under the message. */
    readonly reference?: string,
  ) {
    super(message);
  }
}

/**
 * The call got no answer at all (offline, a timeout): the "no answer" case. People see
 * `NO_ANSWER` ("We couldn't reach He Is Real…") instead of `TRY_AGAIN_LATER` (Joel
 * 25 Nov 2026): it says nothing about our side, only that the connection didn't get through.
 * An answer that came but couldn't be read stays a plain {@link ApiUserUnavailable}.
 */
export class NoAnswer extends ApiUserUnavailable {
  override name = 'NoAnswer';
}

/** Whether `err` is a call that got no answer ({@link NoAnswer}). */
export const isNoAnswer = (err: unknown): boolean => err instanceof NoAnswer;

/** There is no Clerk session, so no request was sent. */
export class NotSignedIn extends Error {
  override name = 'NotSignedIn';
}

/**
 * The API codes that refuse what the person sent or chose (validation, limits, their content's
 * state, a change made meanwhile in another tab, an agreement to give first). Their own message is
 * about the person's input, so web may show it. Every other answer (a technical or protocol 4xx
 * such as `if_match_required` or `idempotency_key_reused`, an unknown or missing code, any 5xx) is
 * shown only as `TRY_AGAIN_LATER` (Joel, 2026-11-09; Codex review of #206), except on the staff
 * pages, which say what failed and why (`staffProblem`, REQ-ERR-051).
 */
export const INPUT_REFUSALS: ReadonlySet<string> = new Set([
  // What they wrote or chose
  'validation_failed',
  'story_text_too_long',
  'story_text_too_short',
  'theme_count',
  'themes_changed',
  // Limits
  'weekly_submission_limit_reached',
  'draft_limit_reached',
  'upload_limit_reached',
  // Their upload or picture
  'media_over_limit',
  'media_failed',
  'media_not_uploaded',
  'image_not_uploaded',
  'image_changed',
  'nothing_to_resume',
  // A moderator approving a story whose file isn't ready yet (Joel, 2026-11-10; M3 plan PR 6)
  'media_not_ready',
  'media_recently_uploaded',
  'media_still_processing',
  // …or whose transcript is still being made, or can't be (TC21)
  'transcript_not_ready',
  'transcript_unavailable',
  // A moderator's decision on a story another moderator decided first, or in a state
  // that no longer allows it
  'already_decided',
  'wrong_status',
  // A video's picture at Bunny isn't the recorded one (Joel, 2026-11-17)
  'picture_changed_at_bunny',
  // Their story's state
  'story_locked',
  'story_not_submittable',
  'story_not_editable',
  // Changed meanwhile (another tab, another admin)
  'stale_version',
  'agreement_version_changed',
  'document_changed',
  // The AI check, for staff: nothing saved yet, another Admin saved first, switched off, an earlier
  // version, or a test still running
  'no_configuration',
  'configuration_changed',
  'ai_check_off',
  'not_current',
  'test_run_in_progress',
  // The Staff page: removing or demoting the last Admin
  'last_admin',
  // An agreement to give first
  'terms_agreement_required',
  'testimony_consent_required',
  'sharing_principles_required',
]);

/**
 * The API codes that are about our side, never what the person sent: protocol and technical
 * refusals (a bug in how our page called the API), the backend failing or unavailable, and what
 * would help an attacker. People see only `TRY_AGAIN_LATER` for these, as for any code in neither
 * list (Joel, 2026-11-09: "errors caused by user mistakes should be visible. errors where the
 * backend is crashing or would be useful for attackers should be generic to the public (except
 * for the restart countdown)"). `service_restarting` is here too, but web names a restart and
 * counts down to when to try again (`restartWait`). The list doesn't change behaviour; it's there
 * so error-codes.spec.ts can check every code the APIs answer is in one list or the other.
 */
export const SYSTEM_CODES: ReadonlySet<string> = new Set([
  // How our page called the API
  'test_story_held_back',
  'if_match_required',
  'idempotency_key_required',
  'idempotency_key_reused',
  'invalid_cursor',
  'unknown_parameter',
  'not_with_paging',
  'invalid_signature',
  // Who's asking: handled by the page itself (sign-in, "This page is for admins")
  'unknown_person',
  'role_required',
  // On the block list: people see only the generic message
  'blocked',
  // Not found: pages that expect it explain it themselves ("this draft no longer exists")
  'not_found',
  'story_not_found',
  // The backend failing or unavailable
  'database_refused',
  'sign_in_unavailable',
  'uploads_unavailable',
  'upload_outcome_unknown',
  'export_unavailable',
  'clerk_unavailable',
  'bunny_unavailable',
  'service_restarting',
]);

/** Whether `err` is a 4xx refusing what the person sent, by a code in `INPUT_REFUSALS`. */
export const isInputRefusal = (err: unknown): boolean =>
  err instanceof ApiUserProblem &&
  err.status < 500 &&
  err.code !== undefined &&
  INPUT_REFUSALS.has(err.code);

/**
 * Whether public pages say only `TRY_AGAIN_LATER` for `err` (staff pages say why:
 * `staffProblem`): anything but being signed out or an input refusal (`isInputRefusal`). That
 * covers a 5xx answer, the database restarting, no answer, a technical 4xx and anything else
 * unexpected; on a public page never its code, status or detail (REQ-ERR-002).
 */
export const isSystemError = (err: unknown): boolean =>
  !(err instanceof NotSignedIn) && !isInputRefusal(err);

/**
 * The seconds until it's worth trying again if `err` is the database restarting (a `503
 * service_restarting`), else undefined. Web names a restart and counts down (Joel, 2026-11-09:
 * "reveal when compute is restarting with a count down but for any other error it should be
 * generic").
 */
export const restartWait = (err: unknown): number | undefined =>
  err instanceof ApiUserProblem ? err.restartingSeconds : undefined;

/**
 * The message for anything on our side or the connection (Joel 25 Nov 2026): `NO_ANSWER`
 * when the call got no answer, otherwise only `TRY_AGAIN_LATER` (Joel, 2026-11-09), then `kept`
 * if given (what of theirs is safe, e.g. "Your story is saved.").
 */
export const ourSideMessage = (err: unknown, kept?: string): string =>
  problemText(isNoAnswer(err), kept);

/**
 * What to tell the person: an input refusal's own message (its `detail`, about what they sent) or
 * `fallback`; for anything else {@link ourSideMessage}.
 */
export function plainMessage(
  err: unknown,
  fallback: string,
  kept?: string,
): string {
  if (isSystemError(err)) return ourSideMessage(err, kept);
  if (err instanceof ApiUserProblem && err.problem.detail) {
    return err.problem.detail;
  }
  return fallback;
}

/** A strong `If-Match` for an aggregate's `version`. */
export const ifMatch = (version: number): string => `"${version}"`;

/** A new `Idempotency-Key` (16–128 characters); reuse it when retrying the same command. */
export const newIdempotencyKey = (): string => crypto.randomUUID();

export interface ApiUserResponse<T> {
  status: number;
  /** The JSON body; undefined for `304` and empty answers. */
  data: T | undefined;
  etag: string | null;
  location: string | null;
  /** The call's reference (its trace id), for an answer that turns out to hold nothing. */
  reference: string;
}

export interface CommandOptions {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** The resource's `version`, for commands that modify it. */
  version?: number;
  /**
   * A tag the API gave out to send back in `If-Match` instead of a version: a moderator's
   * decision names the story's `reviewTag`.
   */
  tag?: string;
  /** Required on non-idempotent `POST`s. */
  idempotencyKey?: string;
  /** `PATCH` bodies are JSON Merge Patch. */
  mergePatch?: boolean;
  /** Cancels the call before TIMEOUT_MS: it then counts as no answer, like a timeout. */
  signal?: AbortSignal;
  /** Sent even if the page is left meanwhile, unless the body is more than browsers take for that. */
  keepalive?: boolean;
}

export interface ApiUser {
  get<T>(
    path: string,
    options?: { ifNoneMatch?: string },
  ): Promise<ApiUserResponse<T>>;
  command<T>(
    path: string,
    options: CommandOptions,
  ): Promise<ApiUserResponse<T>>;
}

/** A call that doesn’t answer in this time counts as unavailable (Cloud Run cold starts included). */
const TIMEOUT_MS = 30_000;

/** Browsers refuse a `keepalive` request once the bodies of those on their way pass 64 KiB. */
const KEEPALIVE_BYTES = 60_000;

/**
 * `fetch` to one of our servers, with the "no answer" rule every browser call follows: when the
 * request gets no answer (offline, the connection dropped, nothing back within TIMEOUT_MS) it
 * throws {@link NoAnswer}, carrying `reference`. On a timeout the request is cancelled, so
 * trying again sends a new one. `init.signal`, if given, cancels it sooner, with the same result.
 * Any answer, an error status included, is returned.
 */
export async function fetchAnswered(
  url: string,
  init: RequestInit,
  reference?: string,
): Promise<Response> {
  // A timer rather than AbortSignal.timeout, so a test can move the page's clock past it. Like
  // that signal it is never cleared: it also cancels reading an answer that stops halfway.
  // In Node (tests, server rendering) it must not keep the process alive either: unref, as
  // AbortSignal.timeout's own timer is. Browsers have no unref.
  const timeout = new AbortController();
  const timer = setTimeout(
    () => timeout.abort(new DOMException('no answer in time', 'TimeoutError')),
    TIMEOUT_MS,
  );
  (timer as { unref?: () => void }).unref?.();
  const sooner = init.signal;
  if (sooner?.aborted) timeout.abort(sooner.reason);
  else
    sooner?.addEventListener('abort', () => timeout.abort(sooner.reason), {
      once: true,
    });
  try {
    return await fetch(url, { ...init, signal: timeout.signal });
  } catch (err) {
    throw new NoAnswer(
      `no answer: ${err instanceof Error ? err.name : 'error'}`,
      reference,
    );
  }
}

/** The client for api-user at `baseUrl` (from `API_USER_URL`), with Clerk's `getToken`. */
export function apiUser(baseUrl: string, getToken: GetToken): ApiUser {
  if (typeof window === 'undefined') {
    throw new Error('api-user is called from the browser only (D32)');
  }
  const base = baseUrl.replace(/\/+$/, '');

  async function call<T>(
    method: string,
    path: string,
    set: (headers: Headers) => void,
    body?: string,
    signal?: AbortSignal,
    keepalive = false,
  ): Promise<ApiUserResponse<T>> {
    const token = await getToken();
    if (!token) throw new NotSignedIn('Not signed in');
    const reference = newReference();
    const headers = new Headers();
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('traceparent', traceparent(reference));
    headers.set('Accept', 'application/json, application/problem+json');
    set(headers);
    let res: Response;
    try {
      res = await fetchAnswered(
        `${base}${path}`,
        {
          method,
          headers,
          body,
          // No cookies: api-user takes the token in Authorization only.
          credentials: 'omit',
          cache: 'no-store',
          signal,
          ...(keepalive && new Blob([body ?? '']).size <= KEEPALIVE_BYTES
            ? { keepalive }
            : {}),
        },
        reference,
      );
    } catch (err) {
      // No answer (offline, a timeout): nothing on our side saw it, so the page reports it
      // once it can reach us again.
      reportNoAnswer(reference);
      throw err;
    }
    // Answered: any "no answer" reports waiting can go now.
    void flushErrorReports();
    if (!res.ok && res.status !== 304) throw await problemOf(res, reference);
    // Answered: if the database was restarting, it's back.
    clearRestarting();
    // A success whose body is cut off or isn't JSON tells us nothing about what was done: the
    // command may well have applied. It's an unknown outcome, like no answer at all, so callers
    // keep their Idempotency-Key and try again (Codex #118).
    let data: T | undefined;
    try {
      const text = res.status === 304 ? '' : await res.text();
      data = text ? (JSON.parse(text) as T) : undefined;
    } catch (err) {
      throw new ApiUserUnavailable(
        `The answer could not be read: ${err instanceof Error ? err.name : 'error'}`,
        reference,
      );
    }
    return {
      status: res.status,
      data,
      etag: res.headers.get('ETag'),
      location: res.headers.get('Location'),
      reference,
    };
  }

  return {
    get: (path, { ifNoneMatch } = {}) =>
      call('GET', path, (h) => {
        if (ifNoneMatch) h.set('If-None-Match', ifNoneMatch);
      }),
    command: (path, o) =>
      call(
        o.method,
        path,
        (h) => {
          if (o.body !== undefined) {
            h.set(
              'Content-Type',
              o.mergePatch
                ? 'application/merge-patch+json'
                : 'application/json',
            );
          }
          if (o.version !== undefined) h.set('If-Match', ifMatch(o.version));
          else if (o.tag !== undefined) h.set('If-Match', `"${o.tag}"`);
          if (o.idempotencyKey) h.set('Idempotency-Key', o.idempotencyKey);
        },
        o.body === undefined ? undefined : JSON.stringify(o.body),
        o.signal,
        o.keepalive,
      ),
  };
}

/** The answer's problem, or a bare one when the body isn't a problem (e.g. a proxy's 502). */
async function problemOf(
  res: Response,
  reference: string,
): Promise<ApiUserProblem> {
  let problem: Problem = {
    type: 'about:blank',
    title: res.statusText || 'Error',
    status: res.status,
  };
  if (
    (res.headers.get('Content-Type') ?? '').startsWith(
      'application/problem+json',
    )
  ) {
    try {
      const body = (await res.json()) as Partial<Problem>;
      if (body && typeof body === 'object' && body.status === res.status) {
        problem = { ...problem, ...body } as Problem;
      }
    } catch {
      // Not JSON after all: keep the bare problem.
    }
  }
  let restarting: number | undefined;
  if (problem.status === 503 && problem.code === 'service_restarting') {
    restarting = restartingSeconds(
      (problem as { retryAfterSeconds?: unknown }).retryAfterSeconds,
      res.headers.get('Retry-After'),
    );
    reportRestarting(restarting, reference);
  }
  if (res.status === 428) {
    // Our bug: a command that modifies a resource went without If-Match.
    console.error('api-user: If-Match was missing on a command (428)');
  }
  return res.status === 412
    ? new StaleVersion(problem, undefined, reference)
    : new ApiUserProblem(problem, restarting, reference);
}
