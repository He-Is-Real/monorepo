import {
  AgreementPage,
  type StepAsks,
} from '@/components/consent/agreement-page';
import { consentReturnPath } from '@/lib/return-path';
import { NarrowColumn } from '@/components/page/page-header';
import { Card } from '@heisreal/web-ui';

/**
 * The frame of /consent/terms and /consent/testimony: the same for everyone; the step itself
 * runs in the browser for the person signed in (agreement-page.tsx), so it needs JavaScript.
 */
export async function AgreementShell({
  asks,
  searchParams,
}: {
  asks: StepAsks;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const returnTo = consentReturnPath((await searchParams)['redirect_url']);
  return (
    <main id="main" className="flex-1 py-10 sm:py-16">
      <NarrowColumn>
        <noscript>
          <Card asChild className="mb-6 p-6">
            <p>
              This step needs JavaScript. Please turn it on, or use a browser
              that has it, to continue.
            </p>
          </Card>
        </noscript>
        <AgreementPage asks={asks} returnTo={returnTo} />
      </NarrowColumn>
    </main>
  );
}
