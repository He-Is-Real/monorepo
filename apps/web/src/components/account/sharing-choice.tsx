import { Suspense, use } from 'react';
import { FoldedText } from '@/components/legal/folded-text';
import { VersionText } from '@/components/legal/version-text';
import type { Agreement } from '@/lib/api-user';
import { shortDate } from '@/lib/legal-text';
import type { ShareLegal } from '@/lib/share-legal';
import { Card, Text } from '@heisreal/web-ui';

/**
 * On the owner's preview of a story they have sent: whether they let us share it on social media,
 * with the words they agreed to, or the latest words when they didn't. It only shows: the choice
 * is made as the story is sent.
 */
export function SharingChoice({
  agreed,
  latest,
}: {
  agreed: Agreement | null;
  /** The latest sharing consent, as the page's server reads it. */
  latest: Promise<ShareLegal>;
}) {
  return (
    <Card
      className="mx-auto mb-8 max-w-measure p-4"
      data-sharing-choice={agreed ? 'allowed' : 'not-allowed'}
    >
      <Text weight="bold">Sharing on social media</Text>
      {agreed ? (
        <>
          <Text>
            You allowed us to share this story on social media on{' '}
            <time dateTime={agreed.agreedAt}>{shortDate(agreed.agreedAt)}</time>
            .
          </Text>
          <VersionText
            document="social-media-sharing-consent"
            version={agreed.version}
            summary={`Read what you agreed to (version ${agreed.version})`}
            className="mt-2"
          />
        </>
      ) : (
        <>
          <Text>
            You haven’t allowed us to share this story on social media.
          </Text>
          <Suspense fallback={null}>
            <LatestText latest={latest} />
          </Suspense>
        </>
      )}
    </Card>
  );
}

/** The latest words, folded; nothing when they can't be read. */
function LatestText({ latest }: { latest: Promise<ShareLegal> }) {
  const { sharing } = use(latest);
  return (
    sharing && (
      <FoldedText
        document="social-media-sharing-consent"
        name="sharing consent"
        version={sharing.version}
        html={sharing.html}
        since={null}
        changes={null}
        className="mt-2"
      />
    )
  );
}
