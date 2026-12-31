import { cacheLife } from 'next/cache';
import { notFound } from 'next/navigation';
import { LegalDocumentPage } from '@/components/legal/legal-document-page';
import { RestartingMessage } from '@/components/restarting/restarting-message';
import {
  getLegalDocument,
  getLegalDocumentVersion,
  legalRestartWait,
  LegalUnavailableError,
  type LegalDocumentName,
} from '@/lib/legal';
import { currentLegalDocument } from '@/lib/current-legal';
import { cachedPage, type PageCacheLife } from '@/lib/page-cache';

/** Thrown inside a saved copy's render when a text can't be read, so that render isn't kept. */
class NotKept extends Error {}

/**
 * Each text's own page, /privacy, /terms… (plan 4e): the latest version from api-public-read, through the one saved
 * read the header's privacy-notice banner shares (current-legal.ts), so a version an admin saves
 * shows within that row's time (page-cache.config.ts) on both. While the database restarts, the
 * restarting message with its countdown (REQ-ERR-020, REQ-ERR-031), never kept as the saved copy.
 */
export async function CurrentDocument({
  document,
}: {
  document: LegalDocumentName;
}) {
  const read = await currentLegalDocument(document);
  const seconds = legalRestartWait(read);
  if (seconds !== undefined)
    return <RestartingMessage seconds={seconds} variant="page" />;
  const doc = read instanceof LegalUnavailableError ? null : read;
  return (
    <LegalDocumentPage
      document={document}
      version={doc?.latest ?? null}
      text={doc?.latest.content ?? null}
      latest={doc?.latest.version ?? null}
      versions={doc?.versions ?? []}
    />
  );
}

const VERSION_PATH = {
  'privacy-notice': '/privacy/versions/[number]',
  'terms-of-use': '/terms/versions/[number]',
  'testimony-consent': '/testimony-consent/versions/[number]',
  'social-media-sharing-consent':
    '/social-media-sharing-consent/versions/[number]',
} as const;

/** /privacy/versions/<n>, and the same for the others (from 0): one version, kept for ever. */
export function DocumentVersion({
  document,
  number,
}: {
  document: LegalDocumentName;
  number: string;
}) {
  if (!/^(0|[1-9][0-9]{0,8})$/.test(number)) notFound();
  return cachedPage(
    VERSION_PATH[document],
    (life) => savedVersion(life, document, number),
    () => renderVersion(document, number, false),
  );
}

async function savedVersion(
  life: PageCacheLife,
  document: LegalDocumentName,
  number: string,
) {
  'use cache';
  cacheLife(life);
  return renderVersion(document, number, true);
}

async function renderVersion(
  document: LegalDocumentName,
  number: string,
  keep: boolean,
) {
  const [version, doc] = await Promise.all([
    getLegalDocumentVersion(document, Number(number)).catch(
      // While the database restarts: the restarting message, in the fresh render only (a saved
      // copy is never one). Any other failure is the error page, as before.
      (err: unknown) => {
        if (keep || legalRestartWait(err) === undefined) throw err;
        return err as LegalUnavailableError;
      },
    ),
    getLegalDocument(document),
  ]);
  if (version instanceof LegalUnavailableError)
    return (
      <RestartingMessage
        seconds={legalRestartWait(version) ?? 0}
        variant="page"
      />
    );
  // A missing version or list isn't kept: the fresh render answers it (404, or without the list).
  if (keep && (!version || !doc)) throw new NotKept();
  if (!version) notFound();
  return (
    <LegalDocumentPage
      document={document}
      version={version}
      text={version.content}
      latest={doc?.latest.version ?? (version.latest ? version.version : null)}
      versions={doc?.versions ?? []}
    />
  );
}
