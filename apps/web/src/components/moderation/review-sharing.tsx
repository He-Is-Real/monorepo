import { useRole } from '@/components/admin/admin-access';
import { VersionText } from '@/components/legal/version-text';
import { shortDate } from '@/lib/legal-text';
import { Card, Text } from '@heisreal/web-ui';
import type { ModerationStory } from './moderation-api';

/**
 * For Admins, on a story that was sent: whether its owner lets us share it on social media, with
 * the words they agreed to. Moderators don't need it to review, and api-admin never gives it to
 * them: their `null` isn't an answer, so the role decides whether this shows.
 */
export function ReviewSharing({ story }: { story: ModerationStory }) {
  const role = useRole();
  const agreed = story.socialMediaSharingConsent;
  if (role !== 'Admin' || !story.submittedAt || agreed === undefined)
    return null;
  return (
    <Card
      className="mx-auto mb-6 max-w-measure p-4"
      data-review-sharing={agreed ? 'allowed' : 'not-allowed'}
    >
      <Text weight="bold">
        {agreed ? 'Social media: allowed' : 'Social media: not allowed'}
      </Text>
      {agreed ? (
        <>
          <Text>
            The person agreed on{' '}
            <time dateTime={agreed.agreedAt}>{shortDate(agreed.agreedAt)}</time>{' '}
            to us sharing this story on social media. Only admins see this.
          </Text>
          <VersionText
            document="social-media-sharing-consent"
            version={agreed.version}
            summary={`Read what they agreed to (version ${agreed.version})`}
            className="mt-2"
          />
        </>
      ) : (
        <Text>
          The person hasn’t agreed to this, so don’t share this story on social
          media. Only admins see this.
        </Text>
      )}
    </Card>
  );
}
