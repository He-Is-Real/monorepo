import type { Metadata } from 'next';
import { connection } from 'next/server';
import { AdminPage } from '@/components/admin/admin-page';
import { AdminTexts } from '@/components/admin/admin-texts';
import { apiAdminUrl } from '@/lib/config';
import { CONSENT_DOCUMENTS } from '@/lib/legal-text';
import { pageMetadata } from '@/lib/seo';

/** Never indexed: it's for staff. */
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      title: 'Consent & legal',
      description:
        'Save new versions of the terms of use, testimony consent, social media sharing consent, privacy notice and sharing principles.',
      path: '/admin/consent',
    }),
    robots: { index: false, follow: false },
  };
}

/**
 * /admin/consent (plan 4e; replaces /admin/legal): the five texts (the four people read and agree
 * to, and the sharing principles), and saving the next version of any of them. For Admin and above: the page asks api-admin from
 * the browser with the person's own token, and api-admin refuses anyone else; web's server
 * renders the same shell for everyone and only hands over api-admin's address.
 */
export default async function AdminConsentPage() {
  await connection();
  return (
    <AdminPage
      title="Consent & legal"
      width="double"
      description={
        <>
          <p>
            Each text has numbered versions. Edit the latest, check what changes
            and how it will look, and save it as the next version. It’s in force
            at once, and saved versions never change.
          </p>
        </>
      }
    >
      <AdminTexts apiAdminUrl={apiAdminUrl()} documents={CONSENT_DOCUMENTS} />
    </AdminPage>
  );
}
