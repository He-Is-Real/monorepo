import type { Metadata } from 'next';
import { connection } from 'next/server';
import { AdminPage } from '@/components/admin/admin-page';
import { AiTestDataset } from '@/components/ai-test-dataset/ai-test-dataset';
import { apiAdminUrl } from '@/lib/config';
import { pageMetadata } from '@/lib/seo';

/** Never indexed: it's for staff. */
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      title: 'AI Test Dataset',
      description: 'The test stories, and what a good check should give each.',
      path: '/admin/ai-test-dataset',
    }),
    robots: { index: false, follow: false },
  };
}

/**
 * /admin/ai-test-dataset: the range and the note Moderators and Admins keep for each test story. The
 * page asks api-admin from the browser with the person's own token, and api-admin refuses anyone
 * else; web's server hands over only api-admin's address.
 */
export default async function AdminAiTestDatasetPage() {
  await connection();
  return (
    <AdminPage
      width="site"
      title="AI Test Dataset"
      description={
        <p>
          These private stories test the AI check. Each range says what rating a
          good check should give that story.
        </p>
      }
    >
      <AiTestDataset apiAdminUrl={apiAdminUrl()} />
    </AdminPage>
  );
}
