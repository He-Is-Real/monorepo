'use client';

import { ourSideProblem } from '@/components/errors/problem';
import { TryAgainLaterNotice } from '@/components/errors/try-again-later';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { type AgreementTexts, agreementTexts } from '@/app/consent/actions';
import { confirmAgreement } from '@/components/auth/account-bootstrap';
import { FoldedText } from '@/components/legal/folded-text';
import { PrivacyNoticeLink } from '@/components/legal/privacy-notice-link';
import {
  Button,
  Checkbox,
  cn,
  Dialog,
  Notice,
  Text,
  textVariants,
} from '@heisreal/web-ui';
import {
  type Agreement,
  type AgreementState,
  type ApiUser,
  ApiUserProblem,
  ApiUserUnavailable,
  isNoAnswer,
  NotSignedIn,
} from '@/lib/api-user';
import { type AgreementName, shortDate } from '@/lib/legal-text';
import { SomeoneElseSignedIn } from '@/lib/personal-session';
import { referenceOf } from '@/lib/reference';
import { answeredAction } from '@/lib/server-action';

const KEY: Record<AgreementName, 'termsOfUse' | 'testimonyConsent'> = {
  'terms-of-use': 'termsOfUse',
  'testimony-consent': 'testimonyConsent',
};

type Ready = Extract<AgreementTexts, { ok: true }>;

/** The texts didn't load: no answer at all (offline, a timeout), or a failure on our side. */
interface Failed {
  failed: true;
  noAnswer: boolean;
  /** The failed call's reference, when it has one (else the message makes a fresh one). */
  reference?: string;
}

/** The problem when a newer version was saved while the person read (its words need the latest). */
const CHANGED = Symbol('changed');

const NAME: Record<AgreementName, string> = {
  'terms-of-use': 'terms of use',
  'testimony-consent': 'testimony consent',
};

/**
 * One step where a person agrees to the latest version of the terms of use or the testimony
 * consent on their account (plan 4e; 8b mockups): the sign-up terms step, "Our terms of use have
 * changed", the testimony consent before a first story, and "Our testimony consent has changed",
 * on their own pages (/consent/terms, /consent/testimony) and inside the share flow.
 *
 * - The text starts folded under "Read the <text> (version N)" (CL4, the folded-texts mockups);
 *   opened, it is the latest version in full.
 * - **Agreed to an older version:** the opened text has a switch, off at first, that shows what
 *   changed from that version to the latest instead, in one redline however many versions came
 *   between.
 * - Nothing is ticked for the person, and nothing is sent until they tick and press Continue. The
 *   page sends back the version it showed (`POST /v1/account/agreements/{agreement}`); if a newer
 *   one was saved meanwhile (409 `agreement_version_changed`) it never sends the old one again: it
 *   reads the latest and the box is unticked. Agreeing again, the step says so and folds the text
 *   with the switch off (CL1); the first time, the step starts again as a fresh page with the new
 *   version (no switch) and a pop-up says the text changed (CL6). Whether the text was opened is
 *   never kept (CL3).
 * - The privacy notice is linked beside the box (8b P1: nothing to tick for it).
 */
export function AgreementStep({
  document,
  agreed,
  userId,
  api,
  heading,
  onAgreed,
  after,
}: {
  document: AgreementName;
  /** What the person agreed to (api-user's account), or null. */
  agreed: Agreement | null;
  /** Clerk's user id for the person (whose agreement this is). */
  userId: string;
  /** api-user for this person only (personal-session.ts). */
  api: ApiUser;
  /** The step's heading, drawn by the page (an h1 on its own page, the flow's h2 in Share). */
  heading: (text: string) => React.ReactNode;
  onAgreed: (state: AgreementState) => void;
  /** Below the button: the way out ("Back", "Not now"). */
  after?: React.ReactNode;
}) {
  const id = useId();
  const [texts, setTexts] = useState<Ready | 'loading' | Failed>('loading');
  const [ticked, setTicked] = useState(false);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<React.ReactNode | typeof CHANGED>(
    null,
  );
  /** A newer version was saved while a first-time reader read: the pop-up saying so (CL6). */
  const [renewed, setRenewed] = useState(false);
  /** Counts those saves: each one folds the text again with its switch off. */
  const [round, setRound] = useState(0);
  const reads = useRef(0);
  const box = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const load = useCallback(
    async (from: number | null) => {
      const mine = ++reads.current;
      setTexts('loading');
      const result: Ready | Failed = await answeredAction(() =>
        agreementTexts(document, from),
      ).then(
        (answer) => (answer.ok ? answer : { failed: true, noAnswer: false }),
        (err: unknown) => ({
          failed: true,
          noAnswer: isNoAnswer(err),
          reference: referenceOf(err),
        }),
      );
      if (reads.current !== mine) return;
      setTexts(result);
    },
    [document],
  );

  useEffect(() => {
    void load(agreed?.version ?? null);
  }, [load, agreed?.version]);

  useEffect(() => {
    if (problem) alert.current?.focus();
  }, [problem, texts]);

  // The heading stays the same element while the texts load, so the step can focus it at once.
  if (texts === 'loading') {
    return (
      <div>
        {heading(title(document, agreed))}
        <div aria-busy="true" className="min-h-[16rem]">
          <Text role="status" tone="quiet">
            Loading…
          </Text>
        </div>
      </div>
    );
  }
  if ('failed' in texts) {
    return (
      <div>
        {heading(title(document, agreed))}
        <TextsUnavailable
          failed={texts}
          // What it compared with before: the agreed version for someone agreeing again.
          onTryAgain={() => void load(agreed?.version ?? null)}
          after={after}
        />
      </div>
    );
  }

  const latest = texts.latest.version;
  const name = NAME[document];
  const reAgree = agreed !== null && agreed.version < latest;

  async function agree(event: React.FormEvent) {
    event.preventDefault();
    if (saving || texts === 'loading' || 'failed' in texts) return;
    if (!ticked) {
      setMissing(true);
      box.current?.focus();
      return;
    }
    setSaving(true);
    setProblem(null);
    try {
      const { data } = await api.command<AgreementState>(
        `/v1/account/agreements/${document}`,
        { method: 'POST', body: { version: latest } },
      );
      if (!data || data.agreed?.version !== latest) {
        throw new ApiUserUnavailable('api-user answered without the agreement');
      }
      confirmAgreement(userId, KEY[document], data);
      onAgreed(data);
    } catch (err) {
      setSaving(false);
      if (
        err instanceof ApiUserProblem &&
        err.code === 'agreement_version_changed'
      ) {
        // Never the old version again: the latest, folded with the switch off, and a fresh tick.
        // Agreeing again, the step says so (CL1); the first time, it starts again as a fresh page
        // and a pop-up says so (CL6).
        setTicked(false);
        setMissing(false);
        setRound((n) => n + 1);
        if (reAgree) setProblem(CHANGED);
        else setRenewed(true);
        void load(agreed?.version ?? null);
        return;
      }
      setProblem(messageFor(err));
    }
  }

  return (
    <div>
      {heading(title(document, agreed, latest))}
      <form
        ref={form}
        noValidate
        onSubmit={agree}
        data-agreement={document}
        data-agreement-version={latest}
      >
        <Intro
          document={document}
          agreed={reAgree ? agreed : null}
          latest={latest}
        />

        {problem && (
          <Notice
            kind="danger"
            ref={alert}
            tabIndex={-1}
            role="alert"
            data-agreement-problem=""
            className="mb-4 outline-none"
          >
            {problem === CHANGED
              ? `We updated the ${name} while you were reading. Tick the box again to agree to version ${latest}.`
              : problem}
          </Notice>
        )}

        <FoldedText
          key={round}
          document={document}
          name={name}
          version={latest}
          html={texts.latest.html}
          since={texts.from?.version ?? null}
          changes={texts.redline}
        />

        <div className="mt-6">
          <Checkbox
            card
            ref={box}
            checked={ticked}
            onChange={(e) => {
              setTicked(e.target.checked);
              setMissing(false);
            }}
            aria-invalid={missing || undefined}
            aria-describedby={missing ? `${id}-missing` : undefined}
            className={cn(
              '[overflow-wrap:anywhere]',
              textVariants({ size: 'intro' }),
            )}
            labelClassName={textVariants({ size: 'inherit', weight: 'bold' })}
          >
            {boxLabel(document, reAgree ? latest : null)}
          </Checkbox>
          {missing && (
            <Text
              id={`${id}-missing`}
              tone="danger"
              weight="bold"
              className="mt-2"
            >
              Tick the box to continue. Nothing is saved until you do.
            </Text>
          )}
        </div>

        <Button type="submit" disabled={saving} wrap className="mt-6">
          {saving ? 'Saving…' : 'Continue'}
        </Button>
        <PrivacyNoticeLink className="mt-4" />
        {after}
      </form>
      <Dialog
        open={renewed}
        title={changedTitle(document)}
        onClose={() => {
          setRenewed(false);
          // Back to the new text, folded, to read it.
          form.current
            ?.querySelector<HTMLElement>('[data-folded-text] summary')
            ?.focus();
        }}
        footer={
          <Button
            type="button"
            onClick={(e) => e.currentTarget.closest('dialog')?.close()}
          >
            OK
          </Button>
        }
        data-agreement-renewed=""
      >
        <Text>
          We updated the {name} while you were reading. Please read version{' '}
          {latest}, then tick the box to agree.
        </Text>
      </Dialog>
    </div>
  );
}

/**
 * The texts didn't load: "We couldn't reach He Is Real…" when the call got no answer, else
 * "Something went wrong…" (REQ-ERR-005, REQ-ERR-001), with the call's reference and Try again.
 */
function TextsUnavailable({
  failed,
  onTryAgain,
  after,
}: {
  failed: Failed;
  onTryAgain: () => void;
  after?: React.ReactNode;
}) {
  return (
    <div data-agreement-unavailable="">
      <TryAgainLaterNotice
        role="alert"
        noAnswer={failed.noAnswer}
        reference={failed.reference}
        onTryAgain={onTryAgain}
      >
        {!failed.noAnswer && (
          <Button variant="outline" wrap className="mt-3" onClick={onTryAgain}>
            Try again
          </Button>
        )}
      </TryAgainLaterNotice>
      {after}
    </div>
  );
}

/** The step's heading, as the 8b mockups have it. */
function title(
  document: AgreementName,
  agreed: Agreement | null,
  latest?: number,
): string {
  const changed =
    agreed !== null && (latest === undefined || agreed.version < latest);
  if (changed) return changedTitle(document);
  return document === 'terms-of-use'
    ? 'Welcome to He Is Real Today'
    : 'Your story and your data';
}

/** "Our terms of use have changed": the re-agree heading, and the first-time pop-up's (CL6). */
function changedTitle(document: AgreementName): string {
  return document === 'terms-of-use'
    ? 'Our terms of use have changed'
    : 'Our testimony consent has changed';
}

/** The words above the text: what the person agreed to before, or what to read. */
function Intro({
  document,
  agreed,
  latest,
}: {
  document: AgreementName;
  /** The older version the person agreed to; null the first time. */
  agreed: Agreement | null;
  latest: number;
}) {
  return agreed ? (
    <Text size="intro" tone="quiet" className="mb-4">
      You agreed to version {agreed.version} on{' '}
      <time dateTime={agreed.agreedAt}>{shortDate(agreed.agreedAt)}</time>.
      Please agree to version {latest} to carry on.
    </Text>
  ) : (
    <Text size="intro" tone="quiet" className="mb-4">
      {document === 'terms-of-use'
        ? 'Please read our terms of use. You must be 18 or over to have an account.'
        : 'Please read our testimony consent. It covers every story you submit.'}
    </Text>
  );
}

/** The box's words: agreeing to `version` when re-agreeing (null the first time). */
function boxLabel(document: AgreementName, version: number | null): string {
  if (version !== null)
    return `I agree to version ${version} of the ${NAME[document]}.`;
  return document === 'terms-of-use'
    ? 'I am 18 or over and agree to the terms of use.'
    : `I agree to the ${NAME[document]}.`;
}

/** What went wrong saving, for the person. */
function messageFor(err: unknown): React.ReactNode {
  if (err instanceof SomeoneElseSignedIn)
    return 'The account signed in on this browser changed while this page was open, so nothing was saved. Reload the page to continue as the person signed in now.';
  if (
    err instanceof NotSignedIn ||
    (err instanceof ApiUserProblem && err.status === 401)
  )
    return 'You’ve been signed out. Sign in again to continue.';
  return ourSideProblem(err);
}
