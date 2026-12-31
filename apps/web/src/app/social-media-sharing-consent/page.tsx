import { CurrentDocument } from '@/components/legal/legal-routes';
import { pageMetadata } from '@/lib/seo';

/** Per request: URLs come from SITE_URL (seo.ts). */
export function generateMetadata() {
  return pageMetadata({
    title: 'Social media sharing consent',
    description:
      'What people agree to when they let He Is Real Today share their story on social media.',
    path: '/social-media-sharing-consent',
  });
}

/** The social media sharing consent's latest version, to read. Agreeing to it is per story, in the share flow. */
export default function SocialMediaSharingConsentPage() {
  return <CurrentDocument document="social-media-sharing-consent" />;
}
