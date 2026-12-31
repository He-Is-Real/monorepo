'use client';

import { TryAgainLaterNotice } from '@/components/errors/try-again-later';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { confirmAgreement } from '@/components/auth/account-bootstrap';
import { agreedTo } from '@/components/share/draft-retry';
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
import type { Asked } from '@/lib/agreements';
import {
  type AgreementState,
  type ApiUser,
  ApiUserProblem,
  ApiUserUnavailable,
} from '@/lib/api-user';
import {
  AGREEMENT_KEY,
  type AgreementKey,
  type AgreementName,
  DOCUMENT_NAMES,
} from '@/lib/legal-text';
import {
  type LoadedAgreementTexts,
  loadAgreementTexts,
} from '@/lib/load-agreement-texts';
import {
  boxLabel,
  changedTitle,
  Intro,
  messageFor,
  stepTitle,
} from './agreement-words';

/** The texts didn't load: no answer at all (offline, a timeout), or a failure on our side. */
type Failed = Extract<LoadedAgreementTexts, { ok: false }>;
type Ready = Extract<LoadedAgreementTexts, { ok: true }>;

/** The problem when a newer version was saved while the person read (its words need the latest). */
const CHANGED = Symbol('changed');

/** What went wrong, and at which text: its message shows there. */
interface Problem {
  document: AgreementName;
  message: React.ReactNode | typeof CHANGED;
}

/** Where the person now stands with each text they agreed to, by the account's field. */
export type AgreedStates = Partial<Record<AgreementKey, AgreementState>>;

/** Each text's words, once read; a text still being read has none. */
type Texts = Partial<Record<AgreementName, LoadedAgreementTexts>>;

/** The texts asked for with their words, once every one is read; else what to show instead. */
function readyTexts(
  asked: Asked[],
  texts: Texts,
): 'loading' | Failed | (Asked & { text: Ready })[] {
  const all = [];
  for (const a of asked) {
    const text = texts[a.document];
    if (!text) return 'loading';
    if (!text.ok) return text;
    all.push({ ...a, text });
  }
  return all;
}

/**
 * One step where a person agrees to the latest version of a text on their account (plan 4e; 8b
 * mockups), or of the texts a story needs, one under the other (the testimony consent and the
 * sharing principles, SP1): the sign-up terms step, "Our terms of use have changed", the step
 * before a first story, and "Our testimony consent has changed", on their own pages
 * (/consent/terms, /consent/testimony) and inside the share flow.
 *
 * - Each text starts folded under "Read the <text> (version N)" (CL4, the folded-texts mockups);
 *   opened, it is the latest version in full.
 * - **Agreed to an older version:** the opened text has a switch, off at first, that shows what
 *   changed from that version to the latest instead, in one redline however many versions came
 *   between.
 * - Nothing is ticked for the person, and nothing is sent until they tick every box and press
 *   Continue. The page sends back the version it showed of each
 *   (`POST /v1/account/agreements/{agreement}`); if a newer one was saved meanwhile (409
 *   `agreement_version_changed`) it never sends the old one again: it reads the latest and that
 *   text's box is unticked. Agreeing again, the step says so and folds the text with the switch off
 *   (CL1); the first time, the step starts again as a fresh page with the new version (no switch)
 *   and a pop-up says the text changed (CL6). Whether the text was opened is never kept (CL3).
 *   A text agreed just before another was refused is sent again with it, which changes nothing.
 * - The privacy notice is linked beside the boxes (8b P1: nothing to tick for it).
 */
export function AgreementStep({
  asked: askedFor,
  userId,
  api,
  heading,
  onAgreed,
  after,
}: {
  /**
   * The texts to agree to, at least one, and what the person agreed to before. Read when the step
   * opens: agreeing to the first of two changes the account under it.
   */
  asked: Asked[];
  /** Clerk's user id for the person (whose agreement this is). */
  userId: string;
  /** api-user for this person only (personal-session.ts). */
  api: ApiUser;
  /** The step's heading, drawn by the page (an h1 on its own page, the flow's h2 in Share). */
  heading: (text: string) => React.ReactNode;
  onAgreed: (states: AgreedStates) => void;
  /** Below the button: the way out ("Back", "Not now"). */
  after?: React.ReactNode;
}) {
  const [asked] = useState(askedFor);
  const [texts, setTexts] = useState<Texts>({});
  const [ticked, setTicked] = useState<AgreementName[]>([]);
  /** Continue was pressed without these boxes. */
  const [missing, setMissing] = useState<AgreementName[]>([]);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The text saved anew while a first-time reader read: the pop-up saying so (CL6). */
  const [renewed, setRenewed] = useState<AgreementName | null>(null);
  /** Counts those saves: each one folds the texts again with their switches off. */
  const [round, setRound] = useState(0);
  const reads = useRef(0);
  const alert = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const load = useCallback(async (which: Asked[]) => {
    const mine = ++reads.current;
    const put = (
      read: (a: Asked, i: number) => LoadedAgreementTexts | undefined,
    ) =>
      setTexts((t) => ({
        ...t,
        ...Object.fromEntries(which.map((a, i) => [a.document, read(a, i)])),
      }));
    put(() => undefined);
    // Compared with the agreed version for someone agreeing again.
    const results = await Promise.all(
      which.map((a) =>
        loadAgreementTexts(a.document, a.agreed?.version ?? null),
      ),
    );
    if (reads.current === mine) put((_, i) => results[i]);
  }, []);

  useEffect(() => {
    void load(asked);
  }, [load, asked]);

  useEffect(() => {
    if (problem) alert.current?.focus();
  }, [problem, texts]);

  const ready = readyTexts(asked, texts);
  // The heading stays the same element while the texts load, so the step can focus it at once.
  if (ready === 'loading') {
    return (
      <div>
        {heading(stepTitle(asked))}
        <div aria-busy="true" className="min-h-[16rem]">
          <Text role="status" tone="quiet">
            Loading…
          </Text>
        </div>
      </div>
    );
  }
  if (!Array.isArray(ready)) {
    return (
      <div>
        {heading(stepTitle(asked))}
        <TextsUnavailable
          failed={ready}
          onTryAgain={() =>
            void load(asked.filter((a) => !texts[a.document]?.ok))
          }
          after={after}
        />
      </div>
    );
  }

  const parts = ready.map(({ document, agreed, text }) => ({
    document,
    text,
    // Null the first time, and for someone on the latest already.
    since: agreed && agreed.version < text.latest.version ? agreed : null,
  }));
  type Part = (typeof parts)[number];

  /** Sends the person's agreement to the version of one text the page showed. */
  async function send({ document, text }: Part): Promise<AgreementState> {
    const { version } = text.latest;
    const { data } = await api.command<AgreementState>(
      `/v1/account/agreements/${document}`,
      { method: 'POST', body: { version } },
    );
    if (!data || data.agreed?.version !== version) {
      throw new ApiUserUnavailable('api-user answered without the agreement');
    }
    confirmAgreement(userId, AGREEMENT_KEY[document], data);
    agreedTo(userId, document); // words of theirs refused for it may be sent again
    return data;
  }

  function refused({ document, since }: Part, err: unknown) {
    setSaving(false);
    if (!(
      err instanceof ApiUserProblem && err.code === 'agreement_version_changed'
    )) {
      setProblem({ document, message: messageFor(err) });
      return;
    }
    // Never the old version again: the latest, folded with the switch off, and a fresh tick.
    // Agreeing again, the step says so (CL1); the first time, it starts again as a fresh page
    // and a pop-up says so (CL6).
    setTicked((t) => t.filter((d) => d !== document));
    setRound((n) => n + 1);
    if (since) setProblem({ document, message: CHANGED });
    else setRenewed(document);
    void load(asked.filter((a) => a.document === document));
  }

  async function agree(event: React.FormEvent) {
    event.preventDefault();
    if (saving) return;
    const unticked = asked
      .map((a) => a.document)
      .filter((d) => !ticked.includes(d));
    setMissing(unticked);
    if (unticked.length > 0) {
      form.current
        ?.querySelector<HTMLElement>(
          `[data-agreement="${unticked[0]}"] input[type="checkbox"][data-agreement-box]`,
        )
        ?.focus();
      return;
    }
    setSaving(true);
    setProblem(null);
    const states: AgreedStates = {};
    for (const part of parts) {
      try {
        states[AGREEMENT_KEY[part.document]] = await send(part);
      } catch (err) {
        refused(part, err);
        return;
      }
    }
    onAgreed(states);
  }

  return (
    <div>
      {heading(
        stepTitle(
          parts.map(({ document, since }) => ({ document, agreed: since })),
        ),
      )}
      <form ref={form} noValidate onSubmit={agree}>
        {parts.map(({ document, text, since }) => (
          <div
            key={document}
            className="mb-6"
            data-agreement={document}
            data-agreement-version={text.latest.version}
          >
            <Intro
              document={document}
              agreed={since}
              latest={text.latest.version}
              named={parts.length > 1}
            />
            {problem?.document === document && (
              <Notice
                kind="danger"
                ref={alert}
                tabIndex={-1}
                role="alert"
                data-agreement-problem=""
                className="mb-4 outline-none"
              >
                {problem.message === CHANGED
                  ? `We updated the ${DOCUMENT_NAMES[document]} while you were reading. Tick the box again to agree to version ${text.latest.version}.`
                  : problem.message}
              </Notice>
            )}
            <FoldedText
              key={round}
              document={document}
              name={DOCUMENT_NAMES[document]}
              version={text.latest.version}
              html={text.latest.html}
              since={text.from?.version ?? null}
              changes={text.redline}
            />
            <AgreeBox
              label={boxLabel(document, since ? text.latest.version : null)}
              ticked={ticked.includes(document)}
              missing={missing.includes(document)}
              onTick={(on) => {
                setTicked((t) => [
                  ...t.filter((d) => d !== document),
                  ...(on ? [document] : []),
                ]);
                setMissing((m) => m.filter((d) => d !== document));
              }}
            />
          </div>
        ))}

        <Button type="submit" disabled={saving} wrap>
          {saving ? 'Saving…' : 'Continue'}
        </Button>
        <PrivacyNoticeLink className="mt-4" />
        {after}
      </form>
      {parts
        .filter((p) => p.document === renewed)
        .map(({ document, text }) => (
          <Dialog
            key={document}
            open
            title={changedTitle([document])}
            onClose={() => {
              setRenewed(null);
              // Back to the new text, folded, to read it.
              form.current
                ?.querySelector<HTMLElement>(
                  `[data-folded-text="${document}"] summary`,
                )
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
              We updated the {DOCUMENT_NAMES[document]} while you were reading.
              Please read version {text.latest.version}, then tick the box to
              agree.
            </Text>
          </Dialog>
        ))}
    </div>
  );
}

/** One text's box, never ticked in advance, and what it says when Continue was pressed without it. */
function AgreeBox({
  label,
  ticked,
  missing,
  onTick,
}: {
  label: string;
  ticked: boolean;
  missing: boolean;
  onTick: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="mt-6">
      <Checkbox
        card
        data-agreement-box=""
        checked={ticked}
        onChange={(e) => onTick(e.target.checked)}
        aria-invalid={missing || undefined}
        aria-describedby={missing ? `${id}-missing` : undefined}
        className={cn(
          '[overflow-wrap:anywhere]',
          textVariants({ size: 'intro' }),
        )}
        labelClassName={textVariants({ size: 'inherit', weight: 'bold' })}
      >
        {label}
      </Checkbox>
      {missing && (
        <Text id={`${id}-missing`} tone="danger" weight="bold" className="mt-2">
          Tick the box to continue. Nothing is saved until you do.
        </Text>
      )}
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
