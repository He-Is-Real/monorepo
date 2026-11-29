import { PrivacyNoticeBannerView } from '@/components/consent/privacy-notice-banner-view';
import { currentLegalDocument } from '@/lib/current-legal';

/**
 * The privacy-notice banner on every page (privacy-notice-banner-view.tsx), given the latest
 * version's number from the same saved read as the /privacy page (current-legal.ts). When the
 * notice can't be read the number is unknown and no banner shows.
 */
export async function PrivacyNoticeBanner() {
  const doc = await currentLegalDocument('privacy-notice');
  return <PrivacyNoticeBannerView latest={doc?.latest.version ?? null} />;
}
