import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type AgreedStates,
  AgreementStep,
} from '@/components/consent/agreement-step';
import { type Asked, storyAgreementsNeeded } from '@/lib/agreements';
import type { Account, ApiUser } from '@/lib/api-user';
import type { AgreementName } from '@/lib/legal-text';
import type { ShareApi } from './share-api';
import type { HeadingRef } from './share-steps';
import { Actions, secondary, StepHeading } from './step-layout';

/** What `account` still has to agree to, now `which` was refused: a story's texts go together. */
const askedFor = (which: AgreementName, account: Account): Asked[] =>
  which !== 'terms-of-use'
    ? storyAgreementsNeeded(account)
    : account.termsOfUse.upToDate
      ? []
      : [{ document: which, agreed: account.termsOfUse.agreed }];

/** Tells one step's texts and versions from another's, so a step starts afresh for new ones. */
export const askedKey = (asked: Asked[]): string =>
  asked.map((a) => `${a.document} ${a.agreed?.version ?? 'none'}`).join();

/**
 * An upload refused until the person agrees (upload-request.ts, `AgreeAgain`): the same
 * agree-again screen, over the step, which stays as it was underneath (the file chosen, an
 * upload under way), so the upload carries on once they agree. Panels asking meanwhile wait
 * for the same answer; the terms of use come first, as api-user checks them first. Its heading
 * takes focus when it opens, and the step's (`heading`) again when it closes.
 */
export function useAgreeAgain(calls: ShareApi, heading: HeadingRef) {
  const [agreeing, setAgreeing] = useState<Asked[] | null>(null);
  const waiting = useRef<((agreed: boolean) => void)[]>([]);
  const agreeHeading = useRef<HTMLHeadingElement>(null);
  /** Answers every panel waiting: agreed, or not (Back). */
  const settle = useCallback((agreed: boolean) => {
    const asked = waiting.current;
    waiting.current = [];
    setAgreeing(null);
    for (const answer of asked) answer(agreed);
  }, []);
  const agreeAgain = useCallback(
    async (which: AgreementName): Promise<boolean> => {
      let account: Account;
      try {
        account = await calls.account();
      } catch {
        // Can't tell now: the panel says why, and trying again asks again.
        return false;
      }
      // Agreed meanwhile (another tab): ask for the upload again at once. The page's account
      // changes only once they agree, so the step underneath stays as it is.
      const asked = askedFor(which, account);
      if (asked.length === 0) return true;
      return new Promise<boolean>((resolve) => {
        waiting.current.push(resolve);
        setAgreeing((open) =>
          open?.[0].document === 'terms-of-use' ? open : asked,
        );
      });
    },
    [calls],
  );
  const wasAgreeing = useRef(false);
  useEffect(() => {
    if (!!agreeing === wasAgreeing.current) return;
    wasAgreeing.current = !!agreeing;
    const h = agreeing ? agreeHeading.current : heading.current;
    h?.focus();
    h?.scrollIntoView({ block: 'start' });
  }, [agreeing]);
  return { agreeing, agreeHeading, settle, agreeAgain };
}

/** The agree-again screen itself, over the step. */
export function AgreeAgainScreen({
  agreeing,
  heading,
  owner,
  api,
  onAgreed,
  onBack,
}: {
  agreeing: Asked[];
  heading: HeadingRef;
  owner: string;
  api: ApiUser;
  onAgreed: (states: AgreedStates) => void;
  onBack: () => void;
}) {
  return (
    <AgreementStep
      key={askedKey(agreeing)}
      asked={agreeing}
      userId={owner}
      api={api}
      heading={(text) => <StepHeading heading={heading}>{text}</StepHeading>}
      onAgreed={onAgreed}
      after={
        <Actions>
          <button type="button" className={secondary} onClick={onBack}>
            Back
          </button>
        </Actions>
      }
    />
  );
}
