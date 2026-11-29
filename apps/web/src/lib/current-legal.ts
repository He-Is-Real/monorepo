import { cacheLife } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { connection } from 'next/server';
import {
  getLegalDocument,
  type LegalDocument,
  type PublicDocument,
} from '@/lib/legal';
import { pageCacheLife, type PageCacheLife } from '@/lib/page-cache';

const CURRENT_PATH = {
  'privacy-notice': '/privacy',
  'terms-of-use': '/terms',
} as const;

/** Thrown inside the saved read when the text can't be read, so that read isn't kept. */
class NotKept extends Error {}

/**
 * A public text's latest version and its list, from api-public-read: one saved read, kept for the
 * time its page's row gives (page-cache.config.ts: /privacy, /terms), shared by the page and the
 * header's privacy-notice banner, so both see the same latest version. Not kept, or not
 * readable from the saved read: read fresh. `null` when it can't be read.
 */
export async function currentLegalDocument(
  document: PublicDocument,
): Promise<LegalDocument | null> {
  await connection();
  const life = pageCacheLife(CURRENT_PATH[document]);
  if (!life) return getLegalDocument(document);
  try {
    return await savedLegalDocument(life, document);
  } catch (err) {
    unstable_rethrow(err);
    return getLegalDocument(document);
  }
}

async function savedLegalDocument(
  life: PageCacheLife,
  document: PublicDocument,
): Promise<LegalDocument> {
  'use cache';
  cacheLife(life);
  const doc = await getLegalDocument(document);
  if (!doc) throw new NotKept();
  return doc;
}
