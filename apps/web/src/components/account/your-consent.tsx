'use client';

import {
  readAccount,
  useAccountState,
} from '@/components/auth/account-bootstrap';
import { TryAgainLaterNotice } from '@/components/errors/try-again-later';
import { VersionText } from '@/components/legal/version-text';
import { TextLink } from '@/components/page/text-link';
import type { Agreement } from '@/lib/api-user';
import {
  type AgreementName,
  DOCUMENT_NAMES,
  DOCUMENT_TITLES,
  documentVersionHref,
  isPublicDocument,
  longDate,
} from '@/lib/legal-text';
import { usePersonalSession } from '@/lib/personal-session';
import { Button, Card, cn, Heading, Text } from '@heisreal/web-ui';

const NOT_AGREED: Record<AgreementName, string> = {
  'testimony-consent':
    'You haven’t agreed to this yet. We’ll ask you before your first story.',
  'sharing-principles':
    'You haven’t agreed to these yet. We’ll ask you when you next share a story.',
  'terms-of-use': 'You haven’t agreed to these yet.',
};

/**
 * "Your consent" on My profile: which version of the testimony consent, the sharing principles (SP1)
 * and the terms of use the person agreed to, and when, each with a link to that version's words (the
 * sharing principles, which have no page of their own, open in place). Where they stand comes
 * from the header's account bootstrap, in the browser. It only shows: agreeing to a newer version
 * is its own step, and withdrawing is Delete my account.
 */
export function YourConsent() {
  const session = usePersonalSession();
  const account = useAccountState(
    session.status === 'signed-in' ? session.userId : null,
  );
  // "Your data" asks a signed-out visitor to sign in.
  if (session.status === 'signed-out') return null;
  return (
    // Until we know who is looking, only its space, as "Your data" does.
    <section
      aria-labelledby="your-consent"
      className={cn('mb-12', session.status === 'unknown' && 'invisible')}
    >
      <Heading level={2} id="your-consent" className="mb-5">
        Your consent
      </Heading>
      {account.status === 'ready' ? (
        <ul className="flex flex-col gap-4">
          <Agreed
            document="testimony-consent"
            agreed={account.account.testimonyConsent.agreed}
          />
          {account.account.sharingPrinciples && (
            <Agreed
              document="sharing-principles"
              agreed={account.account.sharingPrinciples.agreed}
            />
          )}
          <Agreed
            document="terms-of-use"
            agreed={account.account.termsOfUse.agreed}
          />
        </ul>
      ) : account.status === 'failed' ? (
        <TryAgainLaterNotice
          role="alert"
          noAnswer={account.noAnswer}
          reference={account.reference}
          onTryAgain={readAccount}
        >
          {!account.noAnswer && (
            <Button
              variant="outline"
              wrap
              className="mt-3"
              onClick={readAccount}
            >
              Try again
            </Button>
          )}
        </TryAgainLaterNotice>
      ) : (
        <div aria-busy="true" className="min-h-[18rem]">
          <Text role="status" tone="quiet">
            Loading…
          </Text>
        </div>
      )}
    </section>
  );
}

function Agreed({
  document,
  agreed,
}: {
  document: AgreementName;
  agreed: Agreement | null;
}) {
  return (
    <Card asChild className="p-5 sm:p-6">
      <li data-agreed={document}>
        <Heading level={3} className="mb-1">
          {DOCUMENT_TITLES[document]}
        </Heading>
        {agreed ? (
          <>
            <Text size="inherit" tone="quiet">
              You agreed to version {agreed.version} on{' '}
              <time dateTime={agreed.agreedAt}>
                {longDate(agreed.agreedAt)}
              </time>
              .
            </Text>
            {isPublicDocument(document) ? (
              <TextLink
                href={documentVersionHref(document, agreed.version)}
                touch
              >
                Read version {agreed.version} of the {DOCUMENT_NAMES[document]}
              </TextLink>
            ) : (
              <VersionText
                document={document}
                version={agreed.version}
                summary={`Read version ${agreed.version} of the ${DOCUMENT_NAMES[document]}`}
                className="mt-3"
              />
            )}
          </>
        ) : (
          <Text size="inherit" tone="quiet">
            {NOT_AGREED[document]}
          </Text>
        )}
      </li>
    </Card>
  );
}
