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
    title: `Social media sharing consent, version ${number}`,
    description: `Version ${number} of the social media sharing consent of He Is Real Today, as it was in force.`,
    path: `/social-media-sharing-consent/versions/${number}`,
  });
}

/** One version of the social media sharing consent, kept for ever. */
export default async function SocialMediaSharingConsentVersionPage({
  params,
}: {
  params: Promise<{ number: string }>;
}) {
  const { number } = await params;
  return (
    <DocumentVersion document="social-media-sharing-consent" number={number} />
  );
}
