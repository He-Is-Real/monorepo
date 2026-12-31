import { cache } from 'react';
import { cacheLife } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { connection } from 'next/server';
import {
  type LegalDocument,
  LegalUnavailableError,
  type LegalDocumentName,
  readLegalDocument,
} from '@/lib/legal';
import { pageCacheLife, type PageCacheLife } from '@/lib/page-cache';

const CURRENT_PATH = {
  'privacy-notice': '/privacy',
  'terms-of-use': '/terms',
  'testimony-consent': '/testimony-consent',
  'social-media-sharing-consent': '/social-media-sharing-consent',
} as const;

/**
 * Thrown inside the saved read when the text can't be read, so that read isn't kept: a restart's
 * answer is never the saved copy either.
 */
class NotKept extends Error {}

/**
 * A public text's latest version and its list, from api-public-read: one saved read, kept for the
 * time its page's row gives (page-cache.config.ts), shared by the page and the
 * header's privacy-notice banner, so both see the same latest version. Not kept, or not
 * readable from the saved read: read fresh. A {@link LegalUnavailableError} when it can't be read.
 *
 * Once per render (React's `cache`): /privacy reads it for the page and for the banner, and two
 * saved reads of one key that both fail left the page's answer unfinished.
 */
export const currentLegalDocument = cache(async function currentLegalDocument(
  document: LegalDocumentName,
): Promise<LegalDocument | LegalUnavailableError> {
  await connection();
  const life = pageCacheLife(CURRENT_PATH[document]);
  if (!life) return readLegalDocument(document);
  try {
    return await savedLegalDocument(life, document);
  } catch (err) {
    unstable_rethrow(err);
    return readLegalDocument(document);
  }
});

async function savedLegalDocument(
  life: PageCacheLife,
  document: LegalDocumentName,
): Promise<LegalDocument> {
  'use cache';
  cacheLife(life);
  const doc = await readLegalDocument(document);
  if (doc instanceof LegalUnavailableError) throw new NotKept();
  return doc;
}
