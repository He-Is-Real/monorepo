import { cacheLife } from 'next/cache';
import { PrivacyNoticeBannerView } from '@/components/consent/privacy-notice-banner-view';
import { getLegalDocument } from '@/lib/legal';
import { cachedPage, type PageCacheLife } from '@/lib/page-cache';

/** Thrown inside a saved copy's render when the notice can't be read, so that render isn't kept. */
class NotKept extends Error {}

/**
 * The privacy-notice banner on every page (privacy-notice-banner-view.tsx), given the latest
 * version's number from api-public-read's public route. It is kept as long as the /privacy
 * page's own saved copy (page-cache.config.ts), so the banner and the page agree on the latest.
 * When the notice can't be read the number is unknown and no banner shows.
 */
export function PrivacyNoticeBanner() {
  return cachedPage(
    '/privacy',
    (life) => savedBanner(life),
    () => renderBanner(false),
  );
}

async function savedBanner(life: PageCacheLife) {
  'use cache';
  cacheLife(life);
  return renderBanner(true);
}

async function renderBanner(keep: boolean) {
  const doc = await getLegalDocument('privacy-notice');
  if (!doc && keep) throw new NotKept();
  return <PrivacyNoticeBannerView latest={doc?.latest.version ?? null} />;
}
