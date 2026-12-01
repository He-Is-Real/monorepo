import { Card, Heading, Notice, Text } from '@heisreal/web-ui';
import { ErrorReference } from '@/components/errors/error-reference';
import {
  TERMS_AGREEMENT_PATH,
  withReturn,
} from '@/components/consent/consent-prompts';
import { signInHref } from '@/lib/return-path';
import { primary } from './step-layout';

/**
 * The screens Share shows instead of its steps: signed out, loading, a draft that isn't there,
 * a failed load, and the terms of use not agreed yet.
 */

/** The terms of use step (plan 4e), coming back to Share. */
export const TERMS_HREF = withReturn(TERMS_AGREEMENT_PATH, '/share');

export function SignInFirst() {
  return (
    <Card className="p-6 text-center sm:p-8">
      <Heading level={2} className="mb-3">
        Sign in to share your story
      </Heading>
      <Text tone="quiet" className="mb-6">
        Your story is saved to your account as you write, so you can come back
        to it.
      </Text>
      <a href={signInHref('/share')} className={primary}>
        Sign in
      </a>
    </Card>
  );
}

export function LoadingStory() {
  return (
    <div className="min-h-[24rem]" aria-busy="true">
      <Text tone="quiet" role="status" className="text-center">
        Loading…
      </Text>
    </div>
  );
}

export function DraftMissing() {
  return (
    <Card className="p-6 text-center sm:p-8">
      <Heading level={2} className="mb-3">
        This draft isn’t available
      </Heading>
      <Text tone="quiet" className="mb-6">
        It may have been deleted, or it belongs to another account.
      </Text>
      <a href="/share" className={primary}>
        Start a new story
      </a>
    </Card>
  );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <Notice kind="danger" className="sm:p-8">
      <Heading level={2} role="alert" className="mb-3">
        Something went wrong
      </Heading>
      <p>Please try again later. Anything you wrote on this device is kept.</p>
      <ErrorReference className="mt-1 mb-6" />
      <button type="button" className={primary} onClick={onRetry}>
        Try again
      </button>
    </Notice>
  );
}

export function TermsFirst() {
  return (
    <Card className="p-6 text-center sm:p-8">
      <Heading level={2} className="mb-3">
        First, agree to our terms of use
      </Heading>
      <Text tone="quiet" className="mb-6">
        Before you share a story, please read our terms of use and agree to
        them. It only takes a moment.
      </Text>
      <a href={TERMS_HREF} className={primary}>
        Read the terms of use
      </a>
    </Card>
  );
}
