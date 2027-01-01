import type { Metadata } from 'next';
import { connection } from 'next/server';
import { AdminPage } from '@/components/admin/admin-page';
import { AiCheck } from '@/components/ai-check/ai-check';
import { apiAdminUrl } from '@/lib/config';
import { getLegalDocument } from '@/lib/legal';
import { pageMetadata } from '@/lib/seo';

/** Never indexed: it's for staff. */
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      title: 'AI check',
      description: 'What the AI check is told, and how it rates a story.',
      path: '/admin/ai-check',
    }),
    robots: { index: false, follow: false },
  };
}

/**
 * /admin/ai-check: the AI check's configuration, for Moderators to read and Admins to change. The
 * page asks api-admin from the browser with the person's own token, and api-admin refuses anyone
 * else; web's server hands over only api-admin's address and the Sharing Principles' public list of
 * versions.
 */
export default async function AdminAiCheckPage() {
  await connection();
  const principles = await getLegalDocument('sharing-principles');
  return (
    <AdminPage width="site">
      <AiCheck
        apiAdminUrl={apiAdminUrl()}
        principles={principles?.versions ?? null}
      />
    </AdminPage>
  );
}
