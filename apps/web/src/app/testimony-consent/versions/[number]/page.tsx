import { DocumentVersion } from '@/components/legal/legal-routes';
import { pageMetadata } from '@/lib/seo';

/** Per request: URLs come from SITE_URL (seo.ts). */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;
  return pageMetadata({
    title: `Testimony consent, version ${number}`,
    description: `Version ${number} of the testimony consent of He Is Real Today, as it was in force.`,
    path: `/testimony-consent/versions/${number}`,
  });
}

/** One version of the testimony consent, kept for ever: My profile links the one agreed to. */
export default async function TestimonyConsentVersionPage({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;
  return <DocumentVersion document="testimony-consent" number={number} />;
}
