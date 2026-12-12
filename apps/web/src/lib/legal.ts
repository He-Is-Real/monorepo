import { writeLog } from '@heisreal/logging';
import { apiPublicReadUrl, WEBSITE_KEY_HEADER, websiteKey } from './config';
import { outgoingTraceparent } from './trace-context';
import { restartingSecondsOf } from './restarting';
import type { LegalDocumentName } from './legal-text';

// Plan 4e: the four legal texts are public, so web's server reads them from api-public-read like a
// story, with nothing from the visitor's request (only the page's own `traceparent`). The browser then agrees to exactly the
// version it was shown, through api-user (agreement-step.tsx).

/** `LegalDocumentVersion`: one version, without its words. */
export interface LegalVersion {
  /** 0, 1, 2…, in saving order. */
  version: number;
  /** When it was saved, by the database's clock; in force from then. */
  releaseDate: string;
}

/** `LegalDocumentVersionContent`: one version with its Markdown. */
export interface LegalVersionContent extends LegalVersion {
  content: string;
}

/** `LegalDocument`: the latest version with its words, and every version, newest first. */
export interface LegalDocument {
  document: LegalDocumentName;
  latest: LegalVersionContent;
  versions: LegalVersion[];
}

/** `LegalDocumentVersionText`: one version with its words, and whether it's the latest. */
export interface LegalDocumentVersionText extends LegalVersionContent {
  document: LegalDocumentName;
  latest: boolean;
}

const TIMEOUT_MS = 10_000;

/**
 * A legal text couldn't be read from api-public-read. With `restartingSeconds`, it answered
 * `503 service_restarting` (the database is restarting): the page shows the restarting message
 * with that estimate (REQ-ERR-020, REQ-ERR-031) instead of "Something went wrong".
 */
export class LegalUnavailableError extends Error {
  constructor(
    reason: string,
    readonly restartingSeconds?: number,
  ) {
    super(reason);
    this.name = 'LegalUnavailableError';
  }
}

/** The seconds to wait when `err` is api-public-read answering that it's restarting. */
export const legalRestartWait = (err: unknown): number | undefined =>
  err instanceof LegalUnavailableError ? err.restartingSeconds : undefined;

async function read(path: string): Promise<unknown> {
  const res = await fetch(`${apiPublicReadUrl()}${path}`, {
    headers: {
      accept: 'application/json',
      // web's calls share the website's allowance at api-public-read.
      [WEBSITE_KEY_HEADER]: websiteKey(),
      // Only the page's trace, so api-public-read continues it (LG-16 A); nothing of the visitor's.
      traceparent: outgoingTraceparent(),
    },
    // Read fresh each time: a new version is in force the moment it's saved.
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const seconds = await restartingSecondsOf(res);
    throw new LegalUnavailableError(
      seconds === undefined ? `status ${res.status}` : 'restarting',
      seconds,
    );
  }
  return res.json();
}

const isVersion = (v: unknown): v is LegalVersion => {
  const r = v as Partial<LegalVersion> | null;
  return (
    !!r &&
    Number.isInteger(r.version) &&
    (r.version as number) >= 0 &&
    typeof r.releaseDate === 'string'
  );
};

const isContent = (v: unknown): v is LegalVersionContent =>
  isVersion(v) && typeof (v as LegalVersionContent).content === 'string';

const isDocument = (
  v: unknown,
  document: LegalDocumentName,
): v is LegalDocument => {
  const d = v as Partial<LegalDocument> | null;
  return (
    !!d &&
    d.document === document &&
    isContent(d.latest) &&
    Array.isArray(d.versions) &&
    d.versions.every(isVersion)
  );
};

/**
 * A legal text (`GET /v1/legal/documents/{document}`): its latest version with its words, and every
 * version. A {@link LegalUnavailableError} when it can't be read (version 0 of each is always
 * there, so anything else is a fault), with the restart's estimate when api-public-read said so.
 */
export async function readLegalDocument(
  document: LegalDocumentName,
): Promise<LegalDocument | LegalUnavailableError> {
  try {
    const d = await read(`/v1/legal/documents/${document}`);
    if (isDocument(d, document)) return d;
    throw new LegalUnavailableError(
      d === null ? 'not found' : 'unexpected answer',
    );
  } catch (err) {
    writeLog(
      'ERROR',
      `api-public-read: ${document} unavailable: ${err instanceof Error ? err.message : 'error'}`,
    );
    return err instanceof LegalUnavailableError
      ? err
      : new LegalUnavailableError(err instanceof Error ? err.name : 'error');
  }
}

/** {@link readLegalDocument}, `null` when it can't be read. */
export async function getLegalDocument(
  document: LegalDocumentName,
): Promise<LegalDocument | null> {
  const doc = await readLegalDocument(document);
  return doc instanceof LegalUnavailableError ? null : doc;
}

/**
 * One version of a legal text (`GET /v1/legal/documents/{document}/versions/{version}`). `null`
 * when there's no such version; throws when it can't be read (a {@link LegalUnavailableError}
 * when api-public-read answered with an error).
 */
export async function getLegalDocumentVersion(
  document: LegalDocumentName,
  version: number,
): Promise<LegalDocumentVersionText | null> {
  const v = (await read(
    `/v1/legal/documents/${document}/versions/${version}`,
  )) as Partial<LegalDocumentVersionText> | null;
  if (v === null) return null;
  if (
    !isContent({ ...v }) ||
    v.document !== document ||
    v.version !== version ||
    typeof v.latest !== 'boolean'
  ) {
    throw new Error('unexpected answer');
  }
  return v as LegalDocumentVersionText;
}

export * from './legal-text';
