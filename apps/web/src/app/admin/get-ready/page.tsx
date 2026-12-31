import type { Metadata } from 'next';
import { connection } from 'next/server';
import { AdminPage } from '@/components/admin/admin-page';
import { AdminTexts } from '@/components/admin/admin-texts';
import { apiAdminUrl } from '@/lib/config';
import { GET_READY_DOCUMENTS } from '@/lib/legal-text';
import { pageMetadata } from '@/lib/seo';

/** Never indexed: it's for staff. */
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      title: 'Get ready texts',
      description:
        'Save new versions of the preparation guidelines and the questions to guide you.',
      path: '/admin/get-ready',
    }),
    robots: { index: false, follow: false },
  };
}

/**
 * /admin/get-ready: the two texts /get-ready shows that Admins write, in the same editor as
 * /admin/consent. api-admin refuses anyone but an Admin; web's server renders the same shell for
 * everyone and only hands over api-admin's address.
 */
export default async function AdminGetReadyPage() {
  await connection();
  return (
    <AdminPage
      title="Get ready texts"
      width="double"
      description={
        <p>
          The Get ready page shows the latest version of each text. Each “##”
          heading in the guidelines is a subject that opens. The starter topics
          are the highlighted themes, set on the Themes page.
        </p>
      }
    >
      <AdminTexts apiAdminUrl={apiAdminUrl()} documents={GET_READY_DOCUMENTS} />
    </AdminPage>
  );
}
