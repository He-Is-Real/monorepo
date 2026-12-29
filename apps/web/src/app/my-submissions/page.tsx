import type { Metadata } from 'next';
import { connection } from 'next/server';
import { MySubmissions } from '@/components/account/my-submissions';
import { NarrowColumn } from '@/components/page/page-header';
import { pageMetadata } from '@/lib/seo';
import { Card } from '@heisreal/web-ui';

/** Never indexed: it's personal, and the same empty shell for every visitor. */
export function generateMetadata(): Metadata {
  return {
    ...pageMetadata({
      title: 'My submissions',
      description: 'The stories you’ve started or shared.',
      path: '/my-submissions',
    }),
    robots: { index: false, follow: true },
  };
}

/**
 * My submissions: web's server renders the same shell for everyone; the browser fills in the
 * person's stories from api-user, with their space kept so nothing jumps.
 */
export default async function MySubmissionsPage() {
  await connection();
  return (
    <main id="main" className="flex-1 py-12 sm:py-16">
      <NarrowColumn>
        <MySubmissions>
          <noscript>
            <Card asChild className="mb-6 p-6 text-center">
              <p>
                Your submissions need JavaScript. Please turn it on, or use a
                browser that has it, to see them.
              </p>
            </Card>
          </noscript>
        </MySubmissions>
      </NarrowColumn>
    </main>
  );
}
