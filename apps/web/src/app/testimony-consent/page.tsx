import { CurrentDocument } from '@/components/legal/legal-routes';
import { pageMetadata } from '@/lib/seo';

/** Per request: URLs come from SITE_URL (seo.ts). */
export function generateMetadata() {
  return pageMetadata({
    title: 'Testimony consent',
    description:
      'What people agree to before they share a story on He Is Real Today.',
    path: '/testimony-consent',
  });
}

/**
 * The testimony consent's latest version, to read. Agreeing to it is a step of its own
 * (/consent/testimony, and in the share flow).
 */
export default function TestimonyConsentTextPage() {
  return <CurrentDocument document="testimony-consent" />;
}
