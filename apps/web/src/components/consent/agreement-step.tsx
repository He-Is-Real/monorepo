'use client';

import { ourSideProblem } from '@/components/errors/problem';
import { ErrorReference } from '@/components/errors/error-reference';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { type AgreementTexts, agreementTexts } from '@/app/consent/actions';
import { confirmAgreement } from '@/components/auth/account-bootstrap';
import { LegalHtml } from '@/components/legal/legal-html';
import { PrivacyNoticeLink } from '@/components/legal/privacy-notice-link';
import { Redline } from '@/components/legal/redline';
import {
  Button,
  Checkbox,
  cn,
  Disclosure,
  Notice,
  Text,
  TextLink,
  textVariants,
} from '@heisreal/web-ui';
import {
  type Agreement,
  type AgreementState,
  type ApiUser,
  ApiUserProblem,
  ApiUserUnavailable,
  NotSignedIn,
} from '@/lib/api-user';
import { type AgreementName, documentHref, shortDate } from '@/lib/legal-text';
import { SomeoneElseSignedIn } from '@/lib/personal-session';
import { TRY_AGAIN_LATER } from '@/lib/try-again-later';

const KEY: Record<AgreementName, 'termsOfUse' | 'testimonyConsent'> = {
  'terms-of-use': 'termsOfUse',
  'testimony-consent': 'testimonyConsent',
};

type Ready = Extract<AgreementTexts, { ok: true }>;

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
 * - **First time** (`agreed` null): the whole text, scrollable, and one box.
 * - **Agreed to an older version:** what changed from that version to the latest, in one redline
 *   however many versions came between, "Read the full version N", and one box.
 * - Nothing is ticked for the person, and nothing is sent until they tick and press Continue. The
 *   page sends back the version it showed (`POST /v1/account/agreements/{agreement}`); if a newer
 *   one was saved meanwhile (409 `agreement_version_changed`) it never sends the old one again: it
 *   reads the latest, says so, shows what changed, and the box is unticked for them to read and
 *   agree again.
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
  const [texts, setTexts] = useState<Ready | 'loading' | 'failed'>('loading');
  const [ticked, setTicked] = useState(false);
  const [missing, setMissing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<React.ReactNode>(null);
  /** A newer version was saved while the person read: the version they were shown. */
  const [changedFrom, setChangedFrom] = useState<number | null>(null);
  const reads = useRef(0);
  const box = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (from: number | null) => {
      const mine = ++reads.current;
      setTexts('loading');
      const result = await agreementTexts(document, from).catch(
        () => ({ ok: false }) as const,
      );
      if (reads.current !== mine) return;
      setTexts(result.ok ? result : 'failed');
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
  if (texts === 'failed') {
    return (
      <div>
        {heading(title(document, agreed))}
        <div data-agreement-unavailable="">
          <Notice kind="danger">
            <p role="alert">{TRY_AGAIN_LATER}</p>
            <ErrorReference className="mt-1 mb-3" />
            <Button
              variant="outline"
              wrap
              onClick={() => void load(changedFrom ?? agreed?.version ?? null)}
            >
              Try again
            </Button>
          </Notice>
          {after}
        </div>
      </div>
    );
  }

  const latest = texts.latest.version;
  const name = NAME[document];
  const reAgree = agreed !== null && agreed.version < latest;

  async function agree(event: React.FormEvent) {
    event.preventDefault();
    if (saving || texts === 'loading' || texts === 'failed') return;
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
        // Never the old version again: the latest, what changed, and a fresh tick.
        setTicked(false);
        setChangedFrom(latest);
        setProblem(
          `We updated the ${name} while you were reading. Please read what changed, then tick the box again.`,
        );
        void load(reAgree ? (agreed?.version ?? null) : latest);
        return;
      }
      setProblem(messageFor(err));
    }
  }

  return (
    <div>
      {heading(title(document, agreed, latest))}
      <form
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
            {problem}
          </Notice>
        )}

        {reAgree ? (
          <>
            <Redline
              items={texts.redline ?? []}
              label={`What changed in the ${name}`}
            />
            <FullText version={latest} html={texts.latest.html} />
          </>
        ) : (
          <WholeText
            document={document}
            texts={texts}
            changed={changedFrom !== null}
          />
        )}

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
  if (document === 'terms-of-use')
    return changed
      ? 'Our terms of use have changed'
      : 'Welcome to He Is Real Today';
  return changed
    ? 'Our testimony consent has changed'
    : 'Your story and your data';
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
      Here’s what’s different in version {latest}.
    </Text>
  ) : (
    <Text size="intro" tone="quiet" className="mb-4">
      {document === 'terms-of-use'
        ? 'Please read our terms of use. You must be 18 or over to have an account.'
        : 'Please read our testimony consent. It covers every story you submit.'}
    </Text>
  );
}

/**
 * The first time: the whole latest text, scrollable (after what changed, when a newer version
 * was saved while the person read), and for the terms a link to their own page.
 */
function WholeText({
  document,
  texts,
  changed,
}: {
  document: AgreementName;
  texts: Ready;
  /** A newer version was saved while the person read. */
  changed: boolean;
}) {
  const name = NAME[document];
  return (
    <>
      {changed && texts.redline && (
        <Redline
          items={texts.redline}
          label={`What changed in the ${name}`}
          className="mb-4"
        />
      )}
      <section
        aria-label={`The ${name}, version ${texts.latest.version}`}
        data-legal-document={document}
        tabIndex={0}
        className="max-h-[50svh] overflow-y-auto rounded-xl border border-border bg-card px-4 py-4 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:px-5"
      >
        <LegalHtml html={texts.latest.html} />
      </section>
      {document === 'terms-of-use' && (
        <p className="mt-2">
          <TextLink kind="standalone" href={documentHref('terms-of-use')}>
            Read the full terms
          </TextLink>
        </p>
      )}
    </>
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

/** The latest version in full, folded away under the redline ("Read the full version N"). */
function FullText({ version, html }: { version: number; html: string }) {
  return (
    <Disclosure
      variant="long"
      summary={`Read the full version ${version}`}
      className="mt-2"
    >
      <div data-full-version={version}>
        <LegalHtml html={html} />
      </div>
    </Disclosure>
  );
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
