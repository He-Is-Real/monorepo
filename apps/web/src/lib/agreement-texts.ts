import {
  getLegalDocument,
  getLegalDocumentVersion,
  type LegalDocumentName,
  type LegalVersion,
} from '@/lib/legal';
import { renderLegalMarkdown } from '@/lib/markdown';
import { redline, type RedlineItem } from '@/lib/redline';

/** The texts someone agrees to in their browser: on their account, or per story. */
const AGREED: LegalDocumentName[] = [
  'terms-of-use',
  'testimony-consent',
  'social-media-sharing-consent',
];

export type AgreementTexts =
  | {
      ok: true;
      /** The latest version (the one to agree to), rendered. */
      latest: LegalVersion & { html: string };
      /** The version compared from, when it's older than the latest. */
      from: LegalVersion | null;
      /** What changed from `from` to the latest; null without `from`. */
      redline: RedlineItem[] | null;
    }
  | { ok: false };

/** A request for a text to agree to, checked: anyone can send one. */
export interface AgreementRequest {
  document: LegalDocumentName;
  from: number | null;
}

/** `document` and `from` from untrusted input, or `null` when they aren't a text and version. */
export function agreementRequest(
  document: unknown,
  from: unknown,
): AgreementRequest | null {
  if (
    typeof document !== 'string' ||
    !AGREED.includes(document as LegalDocumentName)
  )
    return null;
  if (!(
    from === null ||
    (typeof from === 'number' &&
      Number.isInteger(from) &&
      from >= 0 &&
      from < 1e9)
  ))
    return null;
  return { document: document as LegalDocumentName, from };
}

/**
 * A text to agree to, as its step shows it (plan 4e): the latest version, rendered, and what
 * changed since `from` (the version the person agreed to, or the one the page showed before a
 * newer one was saved), in one go however many versions came between. Read by web's server from
 * api-public-read like every page; `from` is only a version number, nothing about who asks.
 * `{ ok: false }` when the texts can't be read.
 */
export async function readAgreementTexts({
  document,
  from,
}: AgreementRequest): Promise<AgreementTexts> {
  const doc = await getLegalDocument(document);
  if (!doc) return { ok: false };
  const latest = {
    version: doc.latest.version,
    releaseDate: doc.latest.releaseDate,
    html: renderLegalMarkdown(doc.latest.content, { topLevel: 3 }),
  };
  if (from === null || from >= doc.latest.version)
    return { ok: true, latest, from: null, redline: null };
  let before;
  try {
    before = await getLegalDocumentVersion(document, from);
  } catch {
    return { ok: false };
  }
  if (!before) return { ok: false };
  return {
    ok: true,
    latest,
    from: { version: before.version, releaseDate: before.releaseDate },
    redline: redline(before.content, doc.latest.content),
  };
}

/** The address of a text to agree to (app/agreement-texts/route.ts). */
export function agreementTextsHref(
  document: LegalDocumentName,
  from: number | null,
): string {
  const sp = new URLSearchParams({ document });
  if (from !== null) sp.set('from', String(from));
  return `/agreement-texts?${sp}`;
}
