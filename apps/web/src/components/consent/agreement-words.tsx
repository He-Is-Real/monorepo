import { ourSideProblem } from '@/components/errors/problem';
import { Text } from '@heisreal/web-ui';
import type { Asked } from '@/lib/agreements';
import { type Agreement, ApiUserProblem, NotSignedIn } from '@/lib/api-user';
import {
  type AgreementName,
  DOCUMENT_NAMES,
  shortDate,
} from '@/lib/legal-text';
import { SomeoneElseSignedIn } from '@/lib/personal-session';

/** The words of the agreement step (agreement-step.tsx) and its banner, text by text. */

const CHANGED: Record<AgreementName, string> = {
  'terms-of-use': 'Our terms of use have changed',
  'testimony-consent': 'Our testimony consent has changed',
  'sharing-principles': 'Our sharing principles have changed',
};

/** "Our terms of use have changed": the re-agree heading, the banner's, and the pop-up's (CL6). */
export const changedTitle = (documents: AgreementName[]): string =>
  documents.length === 1
    ? CHANGED[documents[0]]
    : `Our ${documents.map((d) => DOCUMENT_NAMES[d]).join(' and ')} have changed`;

const FIRST_TITLE: Record<AgreementName, string> = {
  'terms-of-use': 'Welcome to He Is Real Today',
  'testimony-consent': 'Your story and your data',
  'sharing-principles': 'Our sharing principles',
};

/** The step's heading: the texts that changed since the person agreed, else the first asked. */
export function stepTitle(asked: Asked[]): string {
  const changed = asked.filter((a) => a.agreed !== null);
  return changed.length > 0
    ? changedTitle(changed.map((a) => a.document))
    : FIRST_TITLE[asked[0].document];
}

const FIRST_INTRO: Record<AgreementName, string> = {
  'terms-of-use':
    'Please read our terms of use. You must be 18 or over to have an account.',
  'testimony-consent':
    'Please read our testimony consent. It covers every story you submit.',
  'sharing-principles':
    'Please read our sharing principles. We ask everyone who shares a story to follow them.',
};

/** The words above a text: what the person agreed to before, or what to read. */
export function Intro({
  document,
  agreed,
  latest,
  named,
}: {
  document: AgreementName;
  /** The older version the person agreed to; null the first time. */
  agreed: Agreement | null;
  latest: number;
  /** More than one text is asked for, so the versions say whose they are. */
  named: boolean;
}) {
  return (
    <Text size="intro" tone="quiet" className="mb-4">
      {agreed ? (
        <>
          You agreed to version {agreed.version}
          {named && ` of the ${DOCUMENT_NAMES[document]}`} on{' '}
          <time dateTime={agreed.agreedAt}>{shortDate(agreed.agreedAt)}</time>.
          Please agree to version {latest} to carry on.
        </>
      ) : (
        FIRST_INTRO[document]
      )}
    </Text>
  );
}

/** The box's words: agreeing to `version` when re-agreeing (null the first time). */
export function boxLabel(
  document: AgreementName,
  version: number | null,
): string {
  const text =
    version === null
      ? DOCUMENT_NAMES[document]
      : `version ${version} of the ${DOCUMENT_NAMES[document]}`;
  if (document === 'sharing-principles')
    return `I have read and will follow ${version === null ? 'the ' : ''}${text}.`;
  if (version !== null) return `I agree to ${text}.`;
  return document === 'terms-of-use'
    ? `I am 18 or over and agree to the ${text}.`
    : `I agree to the ${text}.`;
}

/** What went wrong saving, for the person. */
export function messageFor(err: unknown): React.ReactNode {
  if (err instanceof SomeoneElseSignedIn)
    return 'The account signed in on this browser changed while this page was open, so nothing was saved. Reload the page to continue as the person signed in now.';
  if (
    err instanceof NotSignedIn ||
    (err instanceof ApiUserProblem && err.status === 401)
  )
    return 'You’ve been signed out. Sign in again to continue.';
  return ourSideProblem(err);
}
