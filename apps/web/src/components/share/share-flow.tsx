'use client';

import { problemText } from '@/lib/try-again-later';
import { ourSideProblem } from '@/components/errors/problem';
import { ErrorReference } from '@/components/errors/error-reference';
import { restartingProblem } from '@/components/errors/problem';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  buttonVariants,
  Card,
  Checkbox,
  Chip,
  ChipTick,
  ChoiceCards,
  cn,
  Field,
  FieldError,
  FieldHint,
  FieldLabel,
  Heading,
  headingVariants,
  Input,
  Notice,
  Quiet,
  Tag,
  Text,
  Textarea,
  textLinkVariants,
  textVariants,
} from '@heisreal/web-ui';
import { agreementTexts } from '@/app/consent/actions';
import { AgreementStep } from '@/components/consent/agreement-step';
import {
  goToTermsAgreement,
  TERMS_AGREEMENT_PATH,
  withReturn,
} from '@/components/consent/consent-prompts';
import { LegalHtml } from '@/components/legal/legal-html';
import { PrivacyNoticeLink } from '@/components/legal/privacy-notice-link';
import { Redline } from '@/components/legal/redline';
import {
  type Account,
  type Agreement,
  type ApiUser,
  ApiUserProblem,
  ApiUserUnavailable,
  isSystemError,
  plainMessage,
  restartWait,
  StaleVersion,
} from '@/lib/api-user';
import type { AgreementName } from '@/lib/legal-text';
import type { RedlineItem } from '@/lib/redline';
import type { SharingConsent, ShareLegal } from '@/lib/share-legal';
import { signInHref } from '@/lib/return-path';
import {
  type MyStory,
  shareApi,
  type StoryFormat,
  type StoryPicture,
  type SubmissionLimits,
  type ThemeCategory,
  TITLE_MAX,
} from './share-api';
import {
  formatWhen,
  SubmissionsLeft,
  submissionsState,
  UploadsLeft,
  uploadsState,
} from './allowance';
import { ThemePicker } from '@/components/themes/theme-picker';
import { DraftConflict } from './draft-conflict';
import { canCreate, type SubmitAttempt, useDraft } from './use-draft';
import { useRouter } from 'next/navigation';
import {
  ImagePanel,
  type PictureState,
  pictureName,
  type ThumbnailVideo,
} from './image-panel';
import type { MediaFacts } from '@/lib/video-shape';
import {
  fileLimits,
  type FileState,
  mediaName,
  UploadPanel,
} from './upload-panel';
import { AgreeAgain } from './upload-request';
import { OwnMediaPreview, previewHref } from './own-media';

/**
 * The submit flow for written stories (M2 plan PR 4), from the mockup authenticated/submit.html,
 * reordered so consent comes first: Choose → Your story and your data (the testimony consent, plan 4e: only when
 * the person hasn't agreed to its latest version, with what changed if they agreed to an older
 * one) → Prepare (prompts, guidance only, never stored) → Write → Details (optional first name, no
 * email: Clerk has it) → Review (the optional social media sharing box; 18+ is in the terms of use
 * agreed at sign-up) → submitted for review. A video or audio story uploads its file where a
 * written one is written (M2 plan PR 7: upload-panel.tsx), with its title; recording in the
 * browser is left out of M2.
 *
 * Everything personal happens in the browser, against api-user. Nothing is stored
 * before the testimony consent is agreed; the draft is created once it has a title and text, and autosaves
 * (use-draft.ts). The database enforces the agreements and the weekly limit; the page says them plainly.
 */

/**
 * The limits an admin sets and the person's own (`GET /v1/account/limits`): the page
 * shows and checks these, never numbers of its own.
 */
/** The account's field for each text a person agrees to. */
const AGREEMENT_KEY = {
  'terms-of-use': 'termsOfUse',
  'testimony-consent': 'testimonyConsent',
} as const satisfies Record<AgreementName, keyof Account>;

/** Exported for share-flow.spec.tsx (a step rendered on its own). */
export const Limits = createContext<SubmissionLimits | null>(null);
/** The theme count rule in words, as api-user says it: "Choose 1–5 themes". */
export function themeRule(min: number, max: number): string {
  const themes = (n: number) => `${n} theme${n === 1 ? '' : 's'}`;
  if (min === max) return `Choose ${themes(max)}`;
  if (min === 0) return `Choose up to ${themes(max)}`;
  return `Choose ${min}–${max} themes`;
}

function useLimits(): SubmissionLimits {
  const limits = useContext(Limits);
  if (!limits) throw new Error('the submit flow’s limits are loaded first');
  return limits;
}

type Step =
  'choose' | 'consent' | 'prepare' | 'write' | 'details' | 'review' | 'done';

const STEP_LABELS: Record<Exclude<Step, 'done'>, string> = {
  choose: 'Choose',
  consent: 'Your data',
  prepare: 'Prepare',
  write: 'Write',
  details: 'Details',
  review: 'Review',
};
/** A video or audio story's "write" step is its upload. */
const stepLabel = (s: Exclude<Step, 'done'>, format: StoryFormat) =>
  s === 'write' && format !== 'written' ? 'Upload' : STEP_LABELS[s];
const NOUN: Record<StoryFormat, string> = {
  written: 'story',
  video: 'video',
  audio: 'audio file',
};

/**
 * Each step's Continue checks, as the step shows them (one place: the step's own Continue and the
 * steps at the top, which go forward only past steps whose checks pass). Empty: nothing missing.
 * The picture's are the picture gate's (`usePictureGate`), checked after these.
 */
interface WriteProblems {
  title?: string;
  body?: string;
}
function writeProblems(fields: { title: string; body: string }): WriteProblems {
  const p: WriteProblems = {};
  if (!fields.title.trim()) p.title = 'Give your story a title.';
  if (!fields.body.trim()) p.body = 'Write your story here.';
  return p;
}
interface MediaProblems {
  title?: string;
  problem?: string;
}
function mediaProblems(
  title: string,
  format: 'video' | 'audio',
  file: FileState,
): MediaProblems {
  const noun = NOUN[format];
  if (!title.trim()) return { title: 'Give your story a title.' };
  if (file === 'none') return { problem: `Choose your ${noun} to upload.` };
  if (file === 'unfinished') {
    return {
      problem: `Your ${noun} hasn’t finished uploading. Wait for it to finish, or pause it and come back later: your story is saved.`,
    };
  }
  return {};
}
/** The rule submitting checks (themes plan v3), said before the review step. */
function detailsProblem(
  themeIds: string[],
  { min, max }: SubmissionLimits['themes'],
): string | null {
  return themeIds.length < min || themeIds.length > max
    ? `${themeRule(min, max)}.`
    : null;
}
const isEmpty = (o: object) => Object.keys(o).length === 0;

/** The terms of use step (plan 4e), coming back to Share. */
export const TERMS_HREF = withReturn(TERMS_AGREEMENT_PATH, '/share');

export type ShareAuth =
  | { state: 'loading' }
  | { state: 'signed-out' }
  /** `owner`: the person's Clerk user id (scopes what's kept in the tab). */
  | { state: 'signed-in'; api: ApiUser; owner: string };

const PROMPTS = [
  {
    title: 'What was your life like before?',
    text: 'Set the scene. What were you going through?',
  },
  {
    title: 'What happened?',
    text: 'The moment, the encounter, the turning point.',
  },
  { title: 'What changed?', text: 'How is your life different now?' },
];

// The library's button looks, on plain buttons and links; their words wrap at large
// text sizes rather than widening the page.
const primary = buttonVariants({ wrap: true });
const secondary = buttonVariants({ variant: 'outline', wrap: true });

export function ShareFlow({
  auth,
  legal,
}: {
  auth: ShareAuth;
  legal: ShareLegal;
}) {
  if (auth.state === 'loading') {
    return <div className="min-h-[24rem]" aria-busy="true" />;
  }
  if (auth.state === 'signed-out') {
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
  // A new person starts afresh (nothing of the previous one's carries over).
  return (
    <SignedInFlow
      key={auth.owner}
      api={auth.api}
      owner={auth.owner}
      legal={legal}
    />
  );
}

function SignedInFlow({
  api,
  owner,
  legal,
}: {
  api: ApiUser;
  owner: string;
  legal: ShareLegal;
}) {
  const calls = useMemo(() => shareApi(api), [api]);
  const draft = useDraft(calls, owner);
  const [loaded, setLoaded] = useState<
    | { state: 'loading' }
    | { state: 'failed' }
    | {
        state: 'ready';
        account: Account;
        limits: SubmissionLimits;
        themes: ThemeCategory[];
        drafts: MyStory[];
        askConsent: boolean;
      }
  >({ state: 'loading' });
  const [step, setStep] = useState<Step>('choose');
  /** Where to go back to after the consent step, when a save or submission asked for it. */
  const resumeAt = useRef<Step | null>(null);
  /** A story is under way (started, or a draft carried on): the steps after Choose can open. */
  const [started, setStarted] = useState(false);
  // The upload step's file and picture, kept here so the steps at the top can tell whether that
  // step is complete while another one is showing (its panels report them).
  const [file, setFile] = useState<FileState>('none');
  const picture = usePictureGate(
    draft.format === 'video' ? 'thumbnail' : 'picture',
  );
  /** A step to show its Continue checks' messages (the steps at the top stopped there). */
  const [checks, setChecks] = useState<{ step: Step; n: number }>({
    step: 'choose',
    n: 0,
  });
  /** A step chosen at the top couldn't be checked (the story couldn't be read). */
  const [navProblem, setNavProblem] = useState<React.ReactNode>(null);
  const [missingDraft, setMissingDraft] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  /**
   * The step showing, the draft and each step's checks as of the latest render: a step chosen at
   * the top decides again from these after waiting for a save, as the person may have chosen
   * another file or moved on meanwhile.
   */
  const live = useRef<{
    step: Step;
    generation: number;
    complete: (s: Step) => boolean;
  } | null>(null);
  /** Counts the steps chosen at the top: a newer choice drops an older one still waiting. */
  const chosen = useRef(0);

  const go = useCallback((next: Step) => {
    // Any step change (Continue, Back, a step at the top) drops a step chosen at the top that is
    // still waiting: coming back to the same step mustn't let its old answer through (Codex #212,
    // round 3).
    chosen.current += 1;
    moved.current = true;
    setNavProblem(null);
    setStep(next);
  }, []);

  // The draft turned out to be submitted already (a submission whose answer was lost):
  // "Thank you", wherever the person was.
  useEffect(() => {
    if (draft.status === 'submitted') go('done');
  }, [draft.status, go]);

  // A picture chosen on the upload step but not added goes with the step (its panel is gone; a
  // panel shown again says where it starts). One on the story still counts: the steps at the top
  // read it again before going on past the step (`picture.stored`).
  const { reset: resetPicture } = picture;
  useEffect(() => {
    if (step !== 'write') resetPicture();
  }, [step, resetPicture]);

  // Each step's heading takes focus, so keyboard and screen-reader users start at its top.
  useEffect(() => {
    if (!moved.current) return;
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'start' });
  }, [step]);

  const start = useCallback(async () => {
    setLoaded({ state: 'loading' });
    try {
      const [account, limits, themes, drafts] = await Promise.all([
        calls.account(),
        calls.limits(),
        calls.themes(),
        calls.openDrafts(),
      ]);
      // Plan 4e: the testimony consent first, unless they agreed to its latest version.
      const askConsent = !account.testimonyConsent.upToDate;
      setLoaded({
        state: 'ready',
        account,
        limits,
        themes,
        drafts,
        askConsent,
      });
      // Resuming a draft (?draft=…, kept in the address after it was created).
      const id = new URLSearchParams(window.location.search).get('draft');
      if (id && account.termsOfUse.upToDate) {
        if (askConsent) setStep('consent');
        else {
          try {
            // Already submitted (a lost answer that went through): say so.
            setStarted(true);
            setStep((await draft.load(id)) ? 'write' : 'done');
          } catch (err) {
            // Not theirs, or gone: nothing to retry; offer a new story instead.
            if (!(err instanceof ApiUserProblem && err.status === 404))
              throw err;
            window.history.replaceState(window.history.state, '', '/share');
            setMissingDraft(true);
          }
        }
      }
    } catch {
      setLoaded({ state: 'failed' });
    }
  }, [calls]);

  useEffect(() => {
    void start();
  }, [start]);

  // After an upload is counted, and back on Choose: the numbers shown and the drafts listed
  // follow together, so a draft this tab made is offered to carry on even when it filled the
  // open drafts (the old ones stay if this fails).
  const refreshLimits = useCallback(
    () =>
      void Promise.all([calls.limits(), calls.openDrafts()])
        .then(([limits, drafts]) =>
          setLoaded((l) =>
            l.state === 'ready' ? { ...l, limits, drafts } : l,
          ),
        )
        .catch(() => undefined),
    [calls],
  );
  useEffect(() => {
    if (step === 'choose' && moved.current) refreshLimits();
  }, [step, refreshLimits]);

  // A chosen theme was deleted meanwhile: the list is read again to choose from. Answers
  // the list read, or null if it couldn't be.
  const reloadThemes = useCallback(
    () =>
      calls
        .themes()
        .then((themes) => {
          setLoaded((l) => (l.state === 'ready' ? { ...l, themes } : l));
          return themes;
        })
        .catch(() => null),
    [calls],
  );
  useEffect(() => {
    if (draft.themesChanged > 0) void reloadThemes();
  }, [draft.themesChanged, reloadThemes]);

  // A save or submission was refused until the person agrees (a newer version was saved while they
  // wrote): the testimony consent's step, then back to where they were; the terms of use on their
  // own page, coming back to this draft. The draft stays on this device meanwhile.
  const askAgreement = useCallback(
    async (which: 'testimony-consent' | 'terms-of-use', from: Step) => {
      if (which === 'terms-of-use') {
        goToTermsAgreement();
        return;
      }
      try {
        const account = await calls.account();
        setLoaded((l) =>
          l.state === 'ready' ? { ...l, account, askConsent: true } : l,
        );
        resumeAt.current = from;
        go('consent');
      } catch {
        // Can't tell now: the draft's own message stays, and saving again asks again.
      }
    },
    [calls, go],
  );
  useEffect(() => {
    if (draft.agreementNeeded && step !== 'consent')
      void askAgreement(draft.agreementNeeded, step);
    // Only when a save says so, not on every step change (`step` is read, not watched).
  }, [draft.agreementNeeded, askAgreement]);

  // An upload refused until the person agrees (upload-request.ts, `AgreeAgain`): the same
  // agree-again screen, over the step, which stays as it was underneath (the file chosen, an
  // upload under way), so the upload carries on once they agree. Panels asking meanwhile wait
  // for the same answer; the terms of use come first, as api-user checks them first.
  /** The text asked for, and the version the person agreed to (read when it was asked). */
  const [agreeing, setAgreeing] = useState<{
    which: AgreementName;
    agreed: Agreement | null;
  } | null>(null);
  const waiting = useRef<((agreed: boolean) => void)[]>([]);
  const agreeHeading = useRef<HTMLHeadingElement>(null);
  const settleAgreeing = useCallback((agreed: boolean) => {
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
      const state = account[AGREEMENT_KEY[which]];
      if (state.upToDate) return true;
      return new Promise<boolean>((resolve) => {
        waiting.current.push(resolve);
        setAgreeing((open) =>
          open?.which === 'terms-of-use'
            ? open
            : { which, agreed: state.agreed },
        );
      });
    },
    [calls],
  );
  // Its heading takes focus when it opens, and the step's again when it closes.
  const wasAgreeing = useRef(false);
  useEffect(() => {
    if (!!agreeing === wasAgreeing.current) return;
    wasAgreeing.current = !!agreeing;
    const h = agreeing ? agreeHeading.current : heading.current;
    h?.focus();
    h?.scrollIntoView({ block: 'start' });
  }, [agreeing]);

  // The draft's id in the address once it exists, so a reload resumes it.
  useEffect(() => {
    if (!draft.draftId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('draft') === draft.draftId) return;
    url.searchParams.set('draft', draft.draftId);
    window.history.replaceState(window.history.state, '', url);
  }, [draft.draftId]);

  if (loaded.state === 'loading') {
    return (
      <div className="min-h-[24rem]" aria-busy="true">
        <Text tone="quiet" role="status" className="text-center">
          Loading…
        </Text>
      </div>
    );
  }
  if (missingDraft) {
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
  if (loaded.state === 'failed') {
    return (
      <Notice kind="danger" className="sm:p-8">
        <Heading level={2} role="alert" className="mb-3">
          Something went wrong
        </Heading>
        <p>
          Please try again later. Anything you wrote on this device is kept.
        </p>
        <ErrorReference className="mt-1 mb-6" />
        <button type="button" className={primary} onClick={() => void start()}>
          Try again
        </button>
      </Notice>
    );
  }
  const { account, limits, themes, drafts, askConsent } = loaded;
  if (!account.termsOfUse.upToDate) {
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

  const steps = (Object.keys(STEP_LABELS) as Exclude<Step, 'done'>[]).filter(
    (s) => s !== 'consent' || askConsent,
  );
  const after = (s: Step): Step => {
    const i = steps.indexOf(s as Exclude<Step, 'done'>);
    return steps[i + 1] ?? 'done';
  };
  const before = (s: Step): Step => {
    const i = steps.indexOf(s as Exclude<Step, 'done'>);
    return steps[Math.max(0, i - 1)];
  };
  const at = (s: Step) => steps.indexOf(s as Exclude<Step, 'done'>);
  /** A new story or another draft: nothing of the last one's upload step carries over. */
  const startStory = () => {
    setStarted(true);
    setFile('none');
    picture.reset();
  };
  /** Whether a step's Continue would go on now (its own checks, never rules of the nav's). */
  const complete = (s: Step): boolean => {
    if (s === 'choose') return started;
    if (s === 'consent') return account.testimonyConsent.upToDate;
    if (s === 'write') {
      return draft.format === 'written'
        ? isEmpty(writeProblems(draft.fields)) && !picture.pending()
        : isEmpty(
            mediaProblems(
              draft.fields.title,
              draft.format === 'audio' ? 'audio' : 'video',
              file,
            ),
          ) && !picture.pending();
    }
    if (s === 'details')
      return !detailsProblem(draft.fields.themeIds, limits.themes);
    return true;
  };
  live.current = { step, generation: draft.generation, complete };
  /**
   * A step chosen at the top (Joel, 2026-11-10): any earlier one at once (drafts already save;
   * an upload under way just stops); a later one only past steps whose
   * Continue checks pass, else the first that still needs something, with its usual message.
   */
  const goTo = async (target: Step) => {
    if (agreeing || target === step) return;
    setNavProblem(null);
    const mine = ++chosen.current;
    const origin = { step, generation: draft.generation };
    const from = at(step);
    const to = at(target);
    if (to < from) {
      go(target);
      return;
    }
    const between = steps.slice(from, to);
    /** Where the steps' checks stop now (the latest render's), or null to stay with a message. */
    const decide = (check: (s: Step) => boolean) => {
      const stuck = between.find((s) => !check(s));
      if (stuck === step) {
        setChecks((c) => ({ step, n: c.n + 1 }));
        return null;
      }
      return { stuck, next: stuck ?? target };
    };
    const first = decide(complete);
    if (!first) return;
    // As each step's Continue does: the draft is saved before going on past it, and past the
    // upload step only once its picture is added (#211's rules).
    const passed = steps.slice(from, at(first.next));
    if (passed.includes('write')) {
      if (!(await picture.ready(draft.flush))) return;
    } else if (passed.includes('details')) {
      if (!(await draft.flush())) return;
    }
    // Past the upload step from another one, its panel isn't here to say what its picture is:
    // the story's own is read (one whose file never arrived still holds the step back; one only
    // chosen on this device went with the step).
    let stored: StoryPicture | null | undefined;
    let unread = false;
    let unreadBecause: unknown;
    const id = draft.current().draftId;
    if (step !== 'write' && passed.includes('write') && id) {
      try {
        stored = (await calls.story(id)).image;
      } catch (err) {
        unread = true;
        unreadBecause = err;
      }
    }
    // While it saved, the person may have chosen another file, changed a step, moved on or
    // chosen another step: the choice is dropped, or decided again from what's on screen now.
    const now = live.current;
    if (
      mine !== chosen.current ||
      !now ||
      now.step !== origin.step ||
      now.generation !== origin.generation
    )
      return;
    if (unread) {
      setNavProblem(ourSideProblem(unreadBecause));
      return;
    }
    if (stored !== undefined) picture.stored(stored);
    const then = decide(now.complete);
    if (!then) return;
    const { stuck, next } = then;
    if (stuck) setChecks((c) => ({ step: stuck, n: c.n + 1 }));
    go(next);
  };
  const checksFor = (s: Step) => (checks.step === s ? checks.n : 0);
  return (
    <Limits.Provider value={limits}>
      <div>
        {step !== 'done' && (
          <nav aria-label="Steps" className="mb-8">
            <Text
              as="ol"
              size="small"
              className="flex flex-wrap justify-center gap-x-1 gap-y-1"
            >
              {steps.map((s, i) => {
                const current = s === step;
                const done = steps.indexOf(step as Exclude<Step, 'done'>) > i;
                /* eslint-disable @heisreal/web-ui/no-text-look -- the step list's three states
                   (current, done, to come) are a stepper look no library piece has yet */
                const look = current
                  ? 'font-semibold text-foreground underline decoration-2 decoration-brand'
                  : done
                    ? 'text-link'
                    : 'text-secondary-text';
                /* eslint-enable @heisreal/web-ui/no-text-look */
                return (
                  <li key={s}>
                    <button
                      type="button"
                      aria-current={current ? 'step' : undefined}
                      disabled={!!agreeing}
                      onClick={() => void goTo(s)}
                      className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 underline-offset-4 hover:underline disabled:no-underline ${look}`}
                    >
                      {i + 1}. {stepLabel(s, draft.format)}
                      {done && <span className="sr-only"> (done)</span>}
                    </button>
                  </li>
                );
              })}
            </Text>
          </nav>
        )}
        {navProblem && (
          <Text role="alert" tone="danger" className="mb-6 text-center">
            {navProblem}
          </Text>
        )}
        <Card className="p-[16px] sm:p-8">
          {agreeing && (
            <AgreementStep
              key={agreeing.which}
              document={agreeing.which}
              agreed={agreeing.agreed}
              userId={owner}
              api={api}
              heading={(text) => (
                <StepHeading heading={agreeHeading}>{text}</StepHeading>
              )}
              onAgreed={(state) => {
                setLoaded({
                  ...loaded,
                  account: {
                    ...account,
                    [AGREEMENT_KEY[agreeing.which]]: state,
                  },
                });
                settleAgreeing(true);
              }}
              after={
                <Actions>
                  <button
                    type="button"
                    className={secondary}
                    onClick={() => settleAgreeing(false)}
                  >
                    Back
                  </button>
                </Actions>
              }
            />
          )}
          <div hidden={!!agreeing}>
            <AgreeAgain.Provider value={agreeAgain}>
              {step === 'choose' && (
                <ChooseStep
                  heading={heading}
                  drafts={drafts}
                  onStart={(format) => {
                    draft.setFormat(format);
                    startStory();
                    go(after('choose'));
                  }}
                  onContinue={async (id) => {
                    startStory();
                    if (askConsent) {
                      window.history.replaceState(
                        null,
                        '',
                        `/share?draft=${id}`,
                      );
                      go('consent');
                      return;
                    }
                    go((await draft.load(id)) ? 'write' : 'done');
                  }}
                />
              )}
              {step === 'consent' && (
                <AgreementStep
                  key={account.testimonyConsent.agreed?.version ?? 'none'}
                  document="testimony-consent"
                  agreed={account.testimonyConsent.agreed}
                  userId={owner}
                  api={api}
                  heading={(text) => (
                    <StepHeading heading={heading}>{text}</StepHeading>
                  )}
                  onAgreed={async (testimonyConsent) => {
                    setLoaded({
                      ...loaded,
                      account: { ...account, testimonyConsent },
                    });
                    const back = resumeAt.current;
                    resumeAt.current = null;
                    if (back) {
                      // A save refused for this: try it again now.
                      void draft.flush();
                      go(back);
                      return;
                    }
                    const id = new URLSearchParams(window.location.search).get(
                      'draft',
                    );
                    if (id && !draft.draftId) {
                      go((await draft.load(id)) ? 'write' : 'done');
                    } else go(after('consent'));
                  }}
                  after={
                    <Actions>
                      <button
                        type="button"
                        className={secondary}
                        onClick={() => {
                          resumeAt.current = null;
                          go('choose');
                        }}
                      >
                        Back
                      </button>
                    </Actions>
                  }
                />
              )}
              {step === 'prepare' && (
                <PrepareStep
                  heading={heading}
                  format={draft.format}
                  onNext={() => go(after('prepare'))}
                  onBack={() => go(before('prepare'))}
                />
              )}
              {step === 'write' && draft.format !== 'written' && (
                <MediaStep
                  heading={heading}
                  draft={draft}
                  calls={calls}
                  owner={owner}
                  file={file}
                  setFile={setFile}
                  picture={picture}
                  checks={checksFor('write')}
                  refreshLimits={refreshLimits}
                  onNext={() => go(after('write'))}
                  onBack={() => go(before('write'))}
                />
              )}
              {step === 'write' && draft.format === 'written' && (
                <WriteStep
                  heading={heading}
                  draft={draft}
                  calls={calls}
                  owner={owner}
                  picture={picture}
                  checks={checksFor('write')}
                  onNext={() => go(after('write'))}
                  onBack={() => go(before('write'))}
                />
              )}
              {step === 'details' && (
                <DetailsStep
                  heading={heading}
                  draft={draft}
                  themes={themes}
                  checks={checksFor('details')}
                  onNext={() => go(after('details'))}
                  onBack={() => go(before('details'))}
                />
              )}
              {step === 'review' && (
                <ReviewStep
                  heading={heading}
                  draft={draft}
                  owner={owner}
                  themes={themes}
                  sharing={legal.sharing}
                  calls={calls}
                  onAgreementNeeded={(which) =>
                    void askAgreement(which, 'review')
                  }
                  refreshLimits={refreshLimits}
                  refreshThemes={reloadThemes}
                  onEdit={(s) => go(s)}
                  onDone={() => go('done')}
                />
              )}
              {step === 'done' && <DoneStep heading={heading} />}
            </AgreeAgain.Provider>
          </div>
        </Card>
      </div>
    </Limits.Provider>
  );
}

type HeadingRef = React.RefObject<HTMLHeadingElement | null>;
type DraftState = ReturnType<typeof useDraft>;

/**
 * The title's character counter, the same look as the story text's (Joel, 2026-11-28). It
 * counts what the field's maxLength counts (UTF-16 units), so it never shows room the field will
 * not accept. An emoji counts as 2 here although the database counts it as 1: such a title only
 * stops a little early, it is never refused.
 */
function TitleCount({ title }: { title: string }) {
  return (
    <FieldHint className="mt-1">
      {title.length} / {TITLE_MAX} characters.
    </FieldHint>
  );
}

function StepHeading({
  heading,
  children,
}: {
  heading: HeadingRef;
  children: React.ReactNode;
}) {
  return (
    <h2
      ref={heading}
      tabIndex={-1}
      className={cn(
        'mb-4 scroll-mt-4 outline-none',
        headingVariants({ size: 'section' }),
      )}
    >
      {children}
    </h2>
  );
}

function Actions({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-8 flex flex-col-reverse gap-3 sm:flex-row sm:justify-between">
      {children}
    </div>
  );
}

function ChooseStep({
  heading,
  drafts,
  onStart,
  onContinue,
}: {
  heading: HeadingRef;
  drafts: MyStory[];
  onStart: (format: StoryFormat) => void;
  onContinue: (id: string) => Promise<void>;
}) {
  const limits = useLimits();
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<StoryFormat>('written');
  // Starting a story waits at a limit, said plainly: a new draft past the open
  // drafts allowed, or a video or audio story while no upload can start.
  const draftsFull =
    limits.openDrafts.max !== null &&
    limits.openDrafts.open >= limits.openDrafts.max;
  const uploadsHeld =
    format !== 'written' && !!uploadsState(limits.uploads).until;
  const held = draftsFull || uploadsHeld;
  const options = [
    { value: 'written', label: 'Written', note: 'Write it here' },
    { value: 'video', label: 'Video', note: 'Upload a video file' },
    { value: 'audio', label: 'Audio', note: 'Upload an audio file' },
  ] as const;
  const start: Record<StoryFormat, string> = {
    written: 'Write my story',
    video: 'Share my video',
    audio: 'Share my audio',
  };
  return (
    <div>
      <StepHeading heading={heading}>How would you like to share?</StepHeading>
      <ChoiceCards
        legend="Choose how to share"
        name="format"
        options={options}
        value={format}
        onValueChange={setFormat}
      />
      <Text size="small" tone="quiet" className="mt-4">
        Recorded a video or a voice note already? Upload the file. Recording
        straight from this page comes later.
      </Text>
      <Quiet
        as="section"
        aria-label="What you can share this week"
        className="mt-4 flex flex-col gap-2"
      >
        <SubmissionsLeft limits={limits} />
        {format !== 'written' && (
          <>
            <UploadsLeft
              limits={limits.uploads}
              noun={NOUN[format]}
              id="start-uploads"
            />
            <p data-file-limits="">
              {format === 'video' ? 'Videos' : 'Audio files'}:{' '}
              {fileLimits(limits.uploads, format)}
            </p>
          </>
        )}
        {draftsFull && (
          <Text id="start-drafts" tone="normal">
            You have{' '}
            {limits.openDrafts.open === 1
              ? 'a draft'
              : `${limits.openDrafts.open} drafts`}{' '}
            on the go, which is as many as you can keep at once. Carry on with
            {limits.openDrafts.open === 1 ? ' it' : ' one of them'} below, or
            delete one from your account page to start a new one.
          </Text>
        )}
      </Quiet>
      {drafts.length > 0 && (
        <section aria-labelledby="your-drafts" className="mt-8">
          <Heading level={3} size="sub" id="your-drafts" className="mb-3">
            Your drafts
          </Heading>
          <ul className="flex flex-col gap-2">
            {drafts.map((d) => (
              <li
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {d.title}
                  {d.primaryFormat !== 'written' && (
                    <Text as="span" size="inherit" tone="quiet">
                      {' '}
                      ({d.primaryFormat})
                    </Text>
                  )}
                </span>
                <button
                  type="button"
                  className={secondary}
                  disabled={busy}
                  aria-label={`Continue “${d.title}”`}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onContinue(d.id);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  Continue
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Actions>
        <a href="/get-ready" className={secondary}>
          Tips for getting ready
        </a>
        <button
          type="button"
          className={primary}
          disabled={held}
          aria-describedby={
            draftsFull
              ? 'start-drafts'
              : uploadsHeld
                ? 'start-uploads'
                : undefined
          }
          onClick={() => onStart(format)}
        >
          {start[format]}
        </button>
      </Actions>
    </div>
  );
}

function PrepareStep({
  heading,
  format,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  format: StoryFormat;
  onNext: () => void;
  onBack: () => void;
}) {
  return (
    <div>
      <StepHeading heading={heading}>Prepare your story</StepHeading>
      <Text tone="quiet" className="mb-5">
        Some questions to think about before you{' '}
        {format === 'written' ? 'write' : 'record'}. They’re only here to help:
        nothing on this step is saved.
      </Text>
      <ul className="flex flex-col gap-3">
        {PROMPTS.map((p) => (
          <li
            key={p.title}
            className="rounded-xl border-l-[3px] border-brand bg-surface px-4 py-3"
          >
            <Text weight="bold">{p.title}</Text>
            <Text size="small" tone="quiet">
              {p.text}
            </Text>
          </li>
        ))}
      </ul>
      <Actions>
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
        <button type="button" className={primary} onClick={onNext}>
          {format === 'written' ? 'Start writing' : `Upload my ${NOUN[format]}`}
        </button>
      </Actions>
    </div>
  );
}

/** Where "Save Draft and Exit" goes: My submissions, which lists the draft (Joel, 2026-11-14). */
const MY_SUBMISSIONS = '/account#my-submissions';

/**
 * "Save Draft and Exit" (Joel, 2026-11-14 and 2026-11-22: people needn't write their story in one go): waits for the
 * draft's save, then goes to My submissions, where the draft is listed to carry on with. No draft
 * yet and nothing in the fields (text brought back after a reload counts): nothing to save, so it
 * just goes. A draft that can't be saved yet (no
 * title, or no text for a written story) or whose save failed stays here, saying why. A picture
 * still uploading is waited for (leaving would stop it); a video or audio file carries on where it
 * stopped when the person comes back to it.
 */
function useSaveAndExit(draft: DraftState, picture?: PictureGate) {
  const router = useRouter();
  const [exiting, setExiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function saveAndExit() {
    setProblem(null);
    if (picture?.uploading()) return;
    const { title, body, description } = draft.fields;
    if (!draft.current().draftId && !title && !body && !description) {
      router.push(MY_SUBMISSIONS);
      return;
    }
    setExiting(true);
    const saved = await draft.flush();
    if (saved && !picture?.uploading()) {
      router.push(MY_SUBMISSIONS);
      return;
    }
    setExiting(false);
    if (saved) return;
    if (!draft.current().draftId && !canCreate(draft.fields, draft.format)) {
      setProblem(
        draft.format === 'written'
          ? 'Add a title and some of your story first, so it can be saved as a draft.'
          : 'Add a title first, so your story can be saved as a draft.',
      );
    } else if (draft.status !== 'conflict') {
      setProblem('Your latest changes aren’t saved yet. Please try again.');
    }
  }
  return { exiting, problem, saveAndExit };
}

/**
 * The "Save Draft and Exit" button (useSaveAndExit; Joel, 2026-11-22): it carries autosave's
 * state itself. "Saving…" and greyed while a save is under way (autosave's or its own), "Save
 * Draft and Exit" once ready. Sits right of Back in the step's buttons.
 */
function SaveAndExitButton({
  exit,
  saving = false,
  disabled,
}: {
  exit: { exiting: boolean; saveAndExit: () => unknown };
  saving?: boolean;
  disabled?: boolean;
}) {
  const busy = saving || exit.exiting;
  return (
    <button
      type="button"
      className={secondary}
      disabled={disabled || busy}
      onClick={() => void exit.saveAndExit()}
    >
      {busy ? 'Saving…' : 'Save Draft and Exit'}
    </button>
  );
}

/**
 * A step's buttons: Back with "Save Draft and Exit" right of it, Continue on the far right
 * (Joel, 2026-11-22). Phones stack them, Continue on top.
 */
function StepActions({
  draft,
  exit,
  onBack,
}: {
  draft: DraftState;
  exit: ReturnType<typeof useSaveAndExit>;
  onBack: () => void;
}) {
  return (
    <Actions>
      <div className="flex flex-col-reverse gap-3 sm:flex-row">
        <button type="button" className={secondary} onClick={onBack}>
          Back
        </button>
        <SaveAndExitButton exit={exit} saving={draft.status === 'saving'} />
      </div>
      <button type="submit" className={primary}>
        Continue
      </button>
    </Actions>
  );
}

/**
 * What autosave is doing, said plainly. "Saving…" and "Draft saved" (Joel, 2026-11-14) are now
 * shown in the "Save Draft and Exit" button (Joel, 2026-11-22), so here they're for screen
 * readers only; what needs the person's attention stays as text: kept on this device, offline,
 * an error or a conflict, and a problem with "Save Draft and Exit". One polite live region.
 */
function SaveState({
  draft,
  exit,
}: {
  draft: DraftState;
  exit: ReturnType<typeof useSaveAndExit>;
}) {
  const text: Record<string, string> = {
    idle: '',
    unsaved:
      draft.format === 'written'
        ? 'Kept on this device. It’s saved to your account once it has a title and some text.'
        : 'Kept on this device. It’s saved to your account once it has a title.',
    saving: 'Saving…',
    saved: 'Draft saved',
    offline: problemText(draft.noAnswer, 'Your story is kept on this device.'),
    conflict: '',
    error: draft.error ?? '',
    submitted: '',
  };
  const quiet =
    draft.status === 'saving' ||
    draft.status === 'saved' ||
    !text[draft.status];
  return (
    <div className={quiet && !exit.problem ? '' : 'mt-3'}>
      <p
        role="status"
        data-save-state={draft.status}
        className={
          quiet
            ? 'sr-only'
            : textVariants({
                size: 'small',
                tone: draft.status === 'error' ? 'danger' : 'quiet',
              })
        }
      >
        {text[draft.status]}
      </p>
      {(draft.status === 'offline' || draft.status === 'error') &&
        draft.errorReference && (
          <ErrorReference reference={draft.errorReference} className="mt-1" />
        )}
      {exit.problem && (
        <Text role="alert" size="small" tone="danger" className="mt-2">
          {exit.problem}
        </Text>
      )}
      {(draft.status === 'offline' || draft.status === 'error') && (
        <button
          type="button"
          className={`${secondary} mt-2`}
          onClick={() => void draft.flush()}
        >
          Try saving again
        </button>
      )}
      {draft.status === 'conflict' && <DraftConflict draft={draft} />}
    </div>
  );
}

/**
 * The story's picture from its last read (another tab or device, or before a reload). A read
 * answered at an older version than this tab knows is dropped and asked again: it was answered
 * before a change this tab made meanwhile (a new video that took the thumbnail off, a picture
 * added or removed), and showing it would undo that change on screen while the story at the
 * server keeps it.
 */
function useEarlierPicture(
  calls: ReturnType<typeof shareApi>,
  draftId: string | null,
  /** The draft's id and version as this tab knows them now. */
  current: () => { draftId: string | null; version: number | null },
  uploaded = false,
  /** The draft's Reload count: the latest version's picture is read again (REQ-SAV-001). */
  reloads = 0,
) {
  const [story, setStory] = useState<MyStory | null>(null);
  const known = useRef(current);
  known.current = current;
  useEffect(() => {
    if (!draftId) return;
    const id = draftId;
    let live = true;
    // A dropped read is asked again, so the picture is still shown when this tab's own saves
    // moved the version on while it was answered; a few tries, as each save moves it again.
    const read = async (tries: number): Promise<void> => {
      const s = await calls.story(id);
      if (!live) return;
      const now = known.current();
      if (now.draftId === id && now.version && s.version < now.version) {
        if (tries > 1) await read(tries - 1);
        return;
      }
      setStory(s);
    };
    read(3).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [calls, draftId, uploaded, reloads]);
  return story;
}

/**
 * A story's picture as its last read says: added once its file arrived (api-user checks the
 * storage when one story is read; `null` where it isn't checked, as submit allows), else not
 * finished. The rule Continue, the steps at the top and "Review and submit" all use.
 */
function storedPicture(image: StoryPicture | null): PictureState {
  return !image ? 'none' : image.uploaded === false ? 'unfinished' : 'done';
}

/**
 * The upload step's picture: its state as the panel last said, kept in a ref so Continue reads it
 * again after each wait (a picture chosen meanwhile is uploading, Codex #211), and the problem
 * shown. Kept by the flow, not the step, so the steps at the top check it as Continue does.
 */
function usePictureGate(noun: string) {
  const [problem, setProblem] = useState<string | null>(null);
  const state = useRef<PictureState>('none');
  // A problem about the picture is about the picture as it was: gone once it changes.
  const onState = useCallback((next: PictureState) => {
    if (next === state.current) return;
    state.current = next;
    setProblem(null);
  }, []);
  /** Forgets the picture (another story, or its panel left the page). */
  const reset = useCallback(() => {
    state.current = 'none';
    setProblem(null);
  }, []);
  /** The story's own picture, as read while the step's panel isn't on the page. */
  const stored = useCallback(
    (image: StoryPicture | null) => onState(storedPicture(image)),
    [onState],
  );
  /** Whether the picture still holds the step back, now (nothing shown). */
  const pending = () =>
    state.current === 'uploading' ||
    state.current === 'unfinished' ||
    state.current === 'cropping';
  /** Whether the picture holds the step back, saying why. */
  const blocked = () => {
    if (state.current === 'cropping') {
      // A thumbnail being cut is only on this device until it's used (thumbnail crop).
      setProblem('Use this thumbnail, or cancel it, before you go on.');
      return true;
    }
    if (state.current === 'uploading') {
      setProblem(
        `Your ${noun} is still uploading. Wait for it to finish, then continue.`,
      );
      return true;
    }
    if (state.current === 'unfinished') {
      setProblem(
        `Your ${noun} hasn’t been added yet. Try adding it again, or remove it, before you continue.`,
      );
      return true;
    }
    return false;
  };
  /**
   * Whether the step may move on: the picture is added (or there's none) and the draft flushed,
   * checked again after the wait (a picture chosen meanwhile is uploading).
   */
  const ready = async (flush: () => Promise<boolean>) => {
    if (blocked()) return false;
    setProblem(null);
    if (!(await flush())) return false;
    return !blocked();
  };
  /** Whether the picture is uploading now (leaving would stop it), saying so. */
  const uploading = () => {
    if (state.current !== 'uploading') return false;
    setProblem(
      `Your ${noun} is still uploading. Wait for it to finish, then save and exit.`,
    );
    return true;
  };
  return {
    problem,
    onState,
    reset,
    stored,
    pending,
    blocked,
    ready,
    uploading,
  };
}
type PictureGate = ReturnType<typeof usePictureGate>;

function WriteStep({
  heading,
  draft,
  calls,
  owner,
  picture,
  checks,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: DraftState;
  calls: ReturnType<typeof shareApi>;
  owner: string;
  picture: PictureGate;
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  onNext: () => void;
  onBack: () => void;
}) {
  const limits = useLimits();
  const earlier = useEarlierPicture(
    calls,
    draft.draftId,
    draft.current,
    false,
    draft.reloads,
  );
  // The draft exists once it has its title and text, so the picture comes after them.
  const preparePicture = async () => {
    if (!draft.fields.title.trim() || !draft.fields.body.trim()) {
      return 'Write your title and your story first, then add a picture.';
    }
    if (!(await draft.flush())) {
      return 'Your story couldn’t be saved yet, so the picture can’t be added. Please try again.';
    }
    const { draftId: id, version } = draft.current();
    if (!id || !version) return 'Your story isn’t saved yet. Please try again.';
    return { draftId: id, version };
  };
  const [problems, setProblems] = useState<{ title?: string; body?: string }>(
    {},
  );
  /** The step's Continue checks, shown; true if nothing is missing. */
  const check = () => {
    const p = writeProblems(draft.fields);
    setProblems(p);
    return isEmpty(p) && !picture.blocked();
  };
  useEffect(() => {
    if (checks > 0) check();
    // Only when the steps at the top ask (`checks` changes), with the values of that moment.
  }, [checks]);
  const length = [...draft.fields.body.trim()].length;
  // The maximum counts the whole text, as the database does.
  const fullLength = [...draft.fields.body].length;
  const exit = useSaveAndExit(draft, picture);
  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!check()) return;
        if (await picture.ready(draft.flush)) onNext();
      }}
    >
      <StepHeading heading={heading}>Write your story</StepHeading>
      <div className="flex flex-col gap-5">
        <Field id="story-title" hint error={problems.title}>
          <div>
            <FieldLabel>Title</FieldLabel>
            <Input
              size="standard"
              maxLength={TITLE_MAX}
              value={draft.fields.title}
              onChange={(e) => draft.update({ title: e.target.value })}
            />
            <TitleCount title={draft.fields.title} />
            <FieldError className="mt-1" />
          </div>
        </Field>
        <Field id="story-body" hint error={problems.body}>
          <div>
            <FieldLabel>Your story</FieldLabel>
            <Textarea
              className="min-h-72"
              maxLength={limits.storyText.max}
              value={draft.fields.body}
              onChange={(e) => draft.update({ body: e.target.value })}
            />
            <FieldHint className="mt-1">
              {length.toLocaleString('en-GB')} /{' '}
              {limits.storyText.max.toLocaleString('en-GB')} characters. At
              least {limits.storyText.min.toLocaleString('en-GB')} to submit.
            </FieldHint>
            {fullLength > limits.storyText.max && (
              <Text role="alert" size="small" tone="danger" className="mt-1">
                This is over the current limit of{' '}
                {limits.storyText.max.toLocaleString('en-GB')} characters.
                Shorten it before you submit; your shorter versions are saved as
                you go.
              </Text>
            )}
            <FieldError className="mt-1" />
          </div>
        </Field>
        <div>
          <Text weight="bold" className="mb-1.5">
            A picture (optional)
          </Text>
          <ImagePanel
            calls={calls}
            owner={owner}
            format="written"
            draftId={draft.draftId}
            earlier={earlier?.image ?? null}
            prepare={preparePicture}
            setVersion={draft.setVersion}
            current={draft.current}
            changedElsewhere={draft.changedElsewhere}
            whenStale={draft.whenStale}
            onState={picture.onState}
            maxBytes={limits.uploads.imageMaxBytes}
            reloads={draft.reloads}
            conflicted={draft.conflicted}
            knowPicture={draft.knowPicture}
          />
          {picture.problem && (
            <Text role="alert" tone="danger" className="mt-2">
              {picture.problem}
            </Text>
          )}
        </div>
      </div>
      <SaveState draft={draft} exit={exit} />
      <StepActions draft={draft} exit={exit} onBack={onBack} />
    </form>
  );
}

/**
 * A video or audio story's title and file (M2 plan PR 7). The draft is created once it has a
 * title, before the upload (metadata first: a failed upload leaves the draft to come back to).
 */
function MediaStep({
  heading,
  draft,
  calls,
  owner,
  file,
  setFile,
  picture,
  checks,
  refreshLimits,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: DraftState;
  calls: ReturnType<typeof shareApi>;
  owner: string;
  file: FileState;
  setFile: (state: FileState) => void;
  picture: PictureGate;
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  refreshLimits: () => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const limits = useLimits();
  const format = draft.format === 'audio' ? 'audio' : 'video';
  const noun = NOUN[format];
  const [titleProblem, setTitleProblem] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { draftId } = draft;
  /** The step's Continue checks, shown; true if nothing is missing. */
  const check = () => {
    const p = mediaProblems(draft.fields.title, format, file);
    setTitleProblem(p.title ?? null);
    if (!p.title) setProblem(p.problem ?? null);
    return isEmpty(p) && !picture.blocked();
  };
  useEffect(() => {
    if (checks > 0) check();
    // Only when the steps at the top ask (`checks` changes), with the values of that moment.
  }, [checks]);
  // Whether the story has a file (and a picture) from before (another tab or device); read again
  // once this tab's upload is done (Part 1a: whether it replaced a file that couldn't be used).
  const story = useEarlierPicture(
    calls,
    draftId,
    draft.current,
    file === 'uploaded',
    draft.reloads,
  );
  const earlier = (story?.media.length ?? 0) > 0;
  // The video a thumbnail is cut to (thumbnail crop, Joel 2026-11-21): this tab's file as the
  // browser read it, else (a draft carried on elsewhere) the shape our video host reports. A file
  // chosen here whose shape can't be read waits for our video host too.
  const [chosen, setChosen] = useState<{
    file: File;
    facts: MediaFacts;
  } | null>(null);
  const [replaced, setReplaced] = useState(0);
  const onVideo = useCallback(
    (f: File, facts: MediaFacts) => setChosen({ file: f, facts }),
    [],
  );
  const onReplaced = useCallback(() => setReplaced((n) => n + 1), []);
  const hosted = story?.media[0];
  const thumbnailVideo: ThumbnailVideo = {
    shape: chosen
      ? chosen.facts.width && chosen.facts.height
        ? { width: chosen.facts.width, height: chosen.facts.height }
        : null
      : hosted?.width && hosted.height
        ? { width: hosted.width, height: hosted.height }
        : null,
    inTab: !!chosen,
    playable: chosen?.facts.playable ? chosen.file : null,
    replaced,
  };

  const prepare = async () => {
    if (!draft.fields.title.trim()) {
      setTitleProblem('Give your story a title.');
      return 'Give your story a title first, then choose your file.';
    }
    setTitleProblem(null);
    if (!(await draft.flush())) {
      return 'Your story couldn’t be saved yet, so the upload can’t start. Please try again.';
    }
    const { draftId: id, version } = draft.current();
    if (!id || !version) return 'Your story isn’t saved yet. Please try again.';
    return { draftId: id, version };
  };

  const exit = useSaveAndExit(draft, picture);
  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!check()) return;
        if (await picture.ready(draft.flush)) onNext();
      }}
    >
      <StepHeading heading={heading}>Upload your {noun}</StepHeading>
      <div className="flex flex-col gap-5">
        <Field id="story-title" hint error={titleProblem}>
          <div>
            <FieldLabel>Title</FieldLabel>
            <Input
              size="standard"
              maxLength={TITLE_MAX}
              value={draft.fields.title}
              onChange={(e) => draft.update({ title: e.target.value })}
            />
            <TitleCount title={draft.fields.title} />
            <FieldError className="mt-1" />
          </div>
        </Field>
        <div>
          <Text weight="bold" className="mb-1.5">
            Your {noun}
          </Text>
          {/* Part 1a: the file sent before couldn't be used. Joel, 2026-11-14: for an
              audio story's picture video, the recording is asked for again (and a picture if they
              like). Codex r4 F2: "your new file is in" only once api-user says the failed file was
              replaced (a new upload since the failure: `mediaProblem` null again while the story
              is still sent back for its file) and this tab's upload is done, never for an upload
              this tab kept from before the failure. */}
          {story?.mediaProblem === 'unusable' ? (
            <Notice
              kind="info"
              as="p"
              data-media-problem={
                story.unusableFile === 'picture' ? 'picture' : 'unusable'
              }
              className="mb-3"
            >
              {story.unusableFile === 'picture'
                ? 'We couldn’t use your picture. Please upload your recording again, and a picture if you like.'
                : `We couldn’t use your ${format === 'audio' ? 'recording' : 'video'}. Please upload another file.`}
            </Notice>
          ) : (
            story?.unusableFile &&
            file === 'uploaded' && (
              <Notice
                kind="success"
                as="p"
                role="status"
                data-media-problem="replaced"
                className="mb-3"
              >
                Thanks, your new file is in. Send it when you’re ready.
              </Notice>
            )
          )}
          <UploadPanel
            calls={calls}
            owner={owner}
            format={format}
            limits={limits.uploads}
            draftId={draftId}
            hasEarlierFile={earlier}
            prepare={prepare}
            setVersion={draft.setVersion}
            changedElsewhere={draft.changedElsewhere}
            whenStale={draft.whenStale}
            onState={setFile}
            onCounted={refreshLimits}
            onVideo={format === 'video' ? onVideo : undefined}
            onReplaced={format === 'video' ? onReplaced : undefined}
          />
        </div>
        {/* An audio story's picture, or (Joel, 2026-10-30) a video's own thumbnail once the
            video is chosen; without one, Bunny's thumbnail (or the site's audio picture). */}
        {(format === 'audio' || file !== 'none') && (
          <div>
            <Text weight="bold" className="mb-1.5">
              {format === 'video'
                ? 'Add a thumbnail (optional)'
                : 'Add a picture (optional)'}
            </Text>
            <Text size="small" tone="quiet" className="mb-3">
              {format === 'video'
                ? 'The picture shown before your video plays, cut to your video’s shape. Without one, our video host picks a frame.'
                : 'The picture shown while people listen. Without one, we show our own.'}
            </Text>
            <ImagePanel
              calls={calls}
              owner={owner}
              format={format}
              draftId={draftId}
              earlier={story?.image ?? null}
              prepare={prepare}
              setVersion={draft.setVersion}
              current={draft.current}
              changedElsewhere={draft.changedElsewhere}
              whenStale={draft.whenStale}
              onState={picture.onState}
              maxBytes={limits.uploads.imageMaxBytes}
              video={format === 'video' ? thumbnailVideo : undefined}
              reloads={draft.reloads}
              conflicted={draft.conflicted}
              knowPicture={draft.knowPicture}
            />
          </div>
        )}
      </div>
      <SaveState draft={draft} exit={exit} />
      {(problem ?? picture.problem) && (
        <Text role="alert" tone="danger" className="mt-2">
          {problem ?? picture.problem}
        </Text>
      )}
      <StepActions draft={draft} exit={exit} onBack={onBack} />
      <Text size="small" tone="quiet" className="mt-4">
        Your {noun} goes straight to our video host in Frankfurt. Only our team
        sees it until your story is approved.
      </Text>
    </form>
  );
}

function DetailsStep({
  heading,
  draft,
  themes,
  checks,
  onNext,
  onBack,
}: {
  heading: HeadingRef;
  draft: DraftState;
  themes: ThemeCategory[];
  /** Changes when the steps at the top stopped here: show what's missing. */
  checks: number;
  onNext: () => void;
  onBack: () => void;
}) {
  const limits = useLimits();
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = draft.fields.themeIds;
  const { min, max } = limits.themes;
  /** The step's Continue check, shown; true if nothing is missing. */
  const check = () => {
    const p = detailsProblem(chosen, limits.themes);
    setProblem(p);
    return !p;
  };
  useEffect(() => {
    if (checks > 0) check();
    // Only when the steps at the top ask (`checks` changes), with the values of that moment.
  }, [checks]);
  const exit = useSaveAndExit(draft);
  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!check()) return;
        if (await draft.flush()) onNext();
      }}
    >
      <StepHeading heading={heading}>Add some details</StepHeading>
      <div className="flex flex-col gap-6">
        <Field id="story-name" hint>
          <div>
            <FieldLabel>
              Your first name{' '}
              <Text as="span" size="inherit" tone="quiet" weight="regular">
                (optional)
              </Text>
            </FieldLabel>
            {/* "Anonymous" is the name it shows when left empty, so it reads as text, not a faint example. */}
            <Input
              size="standard"
              // eslint-disable-next-line @heisreal/web-ui/no-text-look -- "Anonymous" reads as the name it will show, not a faint example (placeholder colour, no piece)
              className="placeholder:text-secondary-text focus:placeholder:text-transparent"
              placeholder="Anonymous"
              maxLength={80}
              autoComplete="given-name"
              value={draft.fields.bylineName}
              onChange={(e) => draft.update({ bylineName: e.target.value })}
            />
            <FieldHint className="mt-1">
              Shown with your story. Leave it empty to share as Anonymous.
            </FieldHint>
          </div>
        </Field>
        <Field id="story-description" hint>
          <div>
            <FieldLabel>
              Brief description{' '}
              <Text as="span" size="inherit" tone="quiet" weight="regular">
                (optional)
              </Text>
            </FieldLabel>
            <Textarea
              className="min-h-24"
              maxLength={5000}
              value={draft.fields.description}
              onChange={(e) => draft.update({ description: e.target.value })}
            />
            <FieldHint className="mt-1">
              In a sentence or two, what is your story about?
            </FieldHint>
          </div>
        </Field>
        <fieldset aria-describedby="story-themes-hint">
          <Text as="legend" weight="bold" className="mb-1.5">
            Which themes fit your story?
          </Text>
          <Text
            id="story-themes-hint"
            size="small"
            tone="quiet"
            className="mb-3"
          >
            {chosen.length > 0
              ? `${chosen.length} of ${max} chosen. `
              : `${themeRule(min, max)}. `}
            They help people find it.
          </Text>
          <ThemePicker
            categories={themes}
            chosen={chosen}
            renderTheme={(t) => {
              const on = chosen.includes(t.id);
              return (
                <Chip asChild chosen={on}>
                  <label className="cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={on}
                      disabled={!on && chosen.length >= max}
                      onChange={() =>
                        draft.update({
                          themeIds: on
                            ? chosen.filter((id) => id !== t.id)
                            : [...chosen, t.id],
                        })
                      }
                    />
                    {on && <ChipTick />}
                    {t.name}
                  </label>
                </Chip>
              );
            }}
          />
          {problem && (
            <Text role="alert" size="small" tone="danger" className="mt-2">
              {problem}
            </Text>
          )}
        </fieldset>
      </div>
      <SaveState draft={draft} exit={exit} />
      <StepActions draft={draft} exit={exit} onBack={onBack} />
    </form>
  );
}

/**
 * Review and submit. Plan 4e: the testimony consent (agreed before the story started) covers
 * publishing it; the one box here is the optional social media sharing consent for this story,
 * unticked, with its words (they name every platform). Ticked, its version goes with the
 * submission and is recorded in the same write (both or neither; a replay resolves both). If a
 * newer version was saved meanwhile, the submission is refused (409 `agreement_version_changed`),
 * nothing is submitted, and the page shows the latest words and what changed for the person to
 * tick again; it never sends the old version again. The story stays saved as a draft.
 */
export function ReviewStep({
  heading,
  draft,
  owner,
  themes,
  sharing: initialSharing,
  calls,
  refreshLimits,
  refreshThemes,
  onAgreementNeeded,
  onEdit,
  onDone,
}: {
  heading: HeadingRef;
  draft: DraftState;
  /** The signed-in person's Clerk user id: whose kept file names this tab shows. */
  owner: string;
  themes: ThemeCategory[];
  /** The latest social media sharing consent, read by the page's server; null if unreadable. */
  sharing: SharingConsent | null;
  calls: ReturnType<typeof shareApi>;
  /** The page's limits and drafts read again (when the server's answer shows them stale). */
  refreshLimits: () => void;
  /** The themes read again (a chosen one was deleted meanwhile); null if unreadable. */
  refreshThemes: () => Promise<ThemeCategory[] | null>;
  /** A newer terms of use or testimony consent must be agreed first (the draft is kept). */
  onAgreementNeeded: (which: 'testimony-consent' | 'terms-of-use') => void;
  onEdit: (step: Step) => void;
  onDone: () => void;
}) {
  const limits = useLimits();
  const storyId = draft.current().draftId;
  // The sharing consent shown: the page's, or the latest after a newer one was saved meanwhile.
  const [sharing, setSharing] = useState(initialSharing);
  const [changes, setChanges] = useState<RedlineItem[] | null>(null);
  // A story sent back for changes may already allow sharing: said, not asked again (it can't be
  // taken back). Read once; if that fails the box is offered (ticking it again changes nothing).
  const [alreadyShared, setAlreadyShared] = useState(false);
  useEffect(() => {
    if (!storyId) return;
    let live = true;
    calls
      .story(storyId)
      .then((story) => {
        if (live && story?.socialMediaSharingConsent) setAlreadyShared(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [calls, storyId]);
  // The weekly submissions are used up: submitting waits, said before they try.
  const waiting = !draft.submittedBefore && !!submissionsState(limits).until;
  // A submission whose outcome is unknown (an answer lost) is sent again exactly as it was, so
  // its sharing choice is shown as sent, and can't change until it's resolved.
  const [kept, setKept] = useState(() => {
    const { draftId, version } = draft.current();
    return draftId && version ? draft.keptSubmit(draftId, version) : null;
  });
  const [social, setSocial] = useState(() => !!kept?.share);
  const [problem, setProblem] = useState<React.ReactNode>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const [savingDraft, setSavingDraft] = useState(false);
  const f = draft.fields;
  // The story as api-user has it now: the picture (M2 plan PR 10) and the person's own video or
  // audio, signed for them once Bunny has processed it (M3 plan PR 2).
  const own = useEarlierPicture(
    calls,
    draft.draftId,
    draft.current,
    false,
    draft.reloads,
  );
  const picture = own?.image ?? null;
  // The attached files' names, as this tab knows them (never stored at the server).
  const pictureFile =
    picture && draft.draftId
      ? pictureName(owner, draft.draftId, picture.path)
      : null;
  const mediaFile =
    draft.format !== 'written' && draft.draftId
      ? mediaName(owner, draft.draftId)
      : null;
  // "Attached" only with evidence the file arrived (Codex, PR 228): this tab finished uploading it,
  // or Bunny has it (processing starts only once it's there). Otherwise only submit can tell (it
  // asks Bunny), so it isn't confirmed; nothing is said while the story is still being read.
  const media = own?.media[0];
  const mediaState: 'done' | 'failed' | 'unconfirmed' | null =
    draft.format === 'written'
      ? null
      : media?.processing === 'failed'
        ? 'failed'
        : mediaFile ||
            media?.processing === 'ready' ||
            media?.processing === 'processing'
          ? 'done'
          : own
            ? 'unconfirmed'
            : null;
  const pictureState = storedPicture(picture);
  const themeNames = f.themeIds
    .flatMap((id) => themes.flatMap((c) => c.themes).filter((t) => t.id === id))
    .map((t) => t.name);
  const offerSharing = !!sharing && !alreadyShared;

  /** A chosen theme was deleted meanwhile; the person chooses again from the new list. */
  /** `clear`: take the choice off the draft; not while it asks to reload (Reload shows the server's). */
  function chooseThemesAgain(message: string, clear = true) {
    if (clear) draft.update({ themeIds: [] });
    setProblem(
      <>
        {message}.{' '}
        <button
          type="button"
          className={textLinkVariants({ kind: 'standalone' })}
          onClick={() => onEdit('details')}
        >
          Choose themes
        </button>
      </>,
    );
  }

  /** A failure on our side (#206): the database restarting, named, else only the plain message. */
  function failure(err: unknown, kept: string): React.ReactNode {
    const restarting = restartWait(err);
    return restarting !== undefined
      ? restartingProblem(err, restarting, kept)
      : ourSideProblem(err, kept);
  }

  /**
   * A submission whose outcome is unknown, sent again with its own Idempotency-Key: the person
   * already asked to send it, and api-user may still be working on it (Codex #212 round 2), so
   * reading the story's status can't tell. True once it's sent; false if it was refused (nothing
   * sent). Throws while the outcome is still unknown.
   */
  async function resolveKept(tried: SubmitAttempt): Promise<boolean> {
    try {
      const result = await calls.submit(
        tried.draftId,
        tried.version,
        tried.key,
        tried.share,
      );
      draft.settleSubmit(tried.draftId);
      draft.setVersion(result.version);
      draft.forget();
      return true;
    } catch (err) {
      if (
        err instanceof ApiUserUnavailable ||
        (err instanceof ApiUserProblem && err.status >= 500)
      )
        throw err;
      // Refused because the story moved on: the draft's one check (REQ-SAV-001, KC-24). Submitted
      // another way (a retry with another key) if it no longer reads as a draft; else, when
      // anything changed, the page asks to reload. Kept until the story is read (Codex #212
      // round 3): if that read fails, the outcome is still unknown, and the next try settles it.
      if (err instanceof StaleVersion) {
        const outcome = await draft.whenStale();
        if (outcome === 'unreadable') return false;
        draft.settleSubmit(tried.draftId);
        setKept(null);
        return outcome === 'submitted';
      }
      const changed =
        err instanceof ApiUserProblem &&
        (err.code === 'story_not_submittable' || err.code === 'story_locked');
      const sent = changed && !(await draft.load(tried.draftId));
      draft.settleSubmit(tried.draftId);
      setKept(null);
      return sent;
    }
  }

  /**
   * "Save Draft and Exit" (Joel, 2026-11-14; nothing waits on Bunny, Joel 2026-11-10): the draft is kept
   * as it is, to come back to from My submissions (it's saved as the person goes; this makes sure
   * of it), and the page goes there. Not while a submission's outcome is unknown: that submission
   * is settled first, and if it went through, it's "Thank you", not a draft; if it can't be settled
   * yet, nothing is confirmed.
   */
  async function saveAsDraft() {
    setProblem(null);
    setSavingDraft(true);
    try {
      const { draftId, version } = draft.current();
      const unresolved =
        draftId && version ? draft.keptSubmit(draftId, version) : null;
      if (unresolved && (await resolveKept(unresolved))) {
        onDone();
        return;
      }
      if (await draft.flush()) {
        router.push(MY_SUBMISSIONS);
        return;
      }
      // Asked to reload: that message says it all.
      if (!draft.conflicted()) {
        setProblem('Your latest changes aren’t saved yet. Please try again.');
      }
    } catch (err) {
      setProblem(failure(err, 'Your story is kept on this device.'));
    }
    setSavingDraft(false);
  }

  async function submit(again = false) {
    if (waiting) return;
    const chosen = f.themeIds;
    setBusy(true);
    setProblem(null);
    try {
      const saved = await draft.flush();
      const { draftId, version } = draft.current();
      if (!saved || !draftId || !version) {
        setProblem('Your latest changes aren’t saved yet. Please try again.');
        return;
      }
      // The submission being tried, kept by the draft (per person and draft, in this tab's
      // storage) across failures that leave its outcome unknown: no answer, an unreadable one,
      // or a server error. Trying again, after Back or a reload too, replays it, even if it went
      // through and the answer was lost (Codex #118). Settled after a definite refusal, or
      // replaced when the draft has changed. Its body (the sharing box's version) is kept with it.
      const tried = draft.beginSubmit(
        draftId,
        version,
        offerSharing && social && sharing
          ? { version: sharing.version }
          : undefined,
      );
      setKept(tried);
      const result = await calls.submit(
        tried.draftId,
        tried.version,
        tried.key,
        tried.share,
      );
      draft.settleSubmit(draftId);
      draft.setVersion(result.version);
      draft.forget();
      onDone();
    } catch (err) {
      const unknown =
        err instanceof ApiUserUnavailable ||
        (err instanceof ApiUserProblem && err.status >= 500);
      const { draftId } = draft.current();
      const changed =
        err instanceof StaleVersion ||
        (err instanceof ApiUserProblem &&
          (err.code === 'story_not_submittable' ||
            err.code === 'story_locked'));
      if (!unknown && !changed && draftId) {
        // Refused: nothing was submitted or shared; the box is the person's again.
        draft.settleSubmit(draftId);
        setKept(null);
      }
      const restarting = restartWait(err);
      if (
        err instanceof ApiUserProblem &&
        err.code === 'agreement_version_changed'
      ) {
        // A newer sharing consent was saved meanwhile: nothing was submitted. Its words and what
        // changed, and the box unticked; the old version is never sent again.
        const shown = sharing?.version ?? null;
        setSocial(false);
        const latest = await agreementTexts(
          'social-media-sharing-consent',
          shown,
        ).catch(() => ({ ok: false }) as const);
        if (latest.ok) {
          setSharing({
            version: latest.latest.version,
            html: latest.latest.html,
          });
          setChanges(latest.redline);
        }
        setProblem(
          'We updated the social media sharing consent while you were writing, so your story wasn’t submitted yet. It’s saved. Read what changed below, tick the box again if you agree, and submit.',
        );
      } else if (
        err instanceof ApiUserProblem &&
        (err.code === 'testimony_consent_required' ||
          err.code === 'terms_agreement_required')
      ) {
        // A newer testimony consent (or terms) was saved while they wrote: agree, then come back.
        onAgreementNeeded(
          err.code === 'testimony_consent_required'
            ? 'testimony-consent'
            : 'terms-of-use',
        );
      } else if (err instanceof StaleVersion && draftId) {
        // Changed elsewhere: the draft's one check (REQ-SAV-001, KC-24). Submitted again at the
        // newer version only when nothing the person wrote, chose or saw changed, and once.
        // A 412 means this submission wasn't made, so it's settled whatever the check finds.
        // Refused again after the check: ask to reload at once, with no second check.
        if (again) {
          draft.settleSubmit(draftId);
          setKept(null);
          draft.changedElsewhere();
          return;
        }
        const outcome = await draft.whenStale();
        draft.settleSubmit(draftId);
        setKept(null);
        if (outcome === 'submitted') {
          onDone();
          return;
        }
        if (outcome === 'same') {
          await submit(true);
          return;
        }
        // Deleting a theme takes it off every draft carrying it, which moves the story's version
        // on: if a chosen theme has left the list, that's why, not another tab.
        const fresh =
          outcome === 'changed' && chosen.length > 0
            ? await refreshThemes()
            : null;
        if (
          fresh &&
          chosen.some(
            (id) => !fresh.some((c) => c.themes.some((t) => t.id === id)),
          )
        ) {
          chooseThemesAgain('Themes have changed, please choose again', false);
        }
        // The page asks to reload (the draft's message) either way.
      } else if (changed && draftId) {
        // Already submitted (a submission whose answer was lost, then retried with another
        // key): "Thank you", not an error. Otherwise it changed elsewhere: check it again. The
        // submission stays kept until that read answers: if it fails, the outcome is unknown.
        const editable = await draft
          .load(draftId)
          .catch((e: unknown) => ({ failed: e }));
        if (typeof editable !== 'boolean') {
          setProblem(failure(editable.failed, 'Your story is saved.'));
          return;
        }
        draft.settleSubmit(draftId);
        setKept(null);
        if (!editable) {
          onDone();
          return;
        }
        // Deleting a theme takes it off every draft carrying it, which moves the story's version
        // on, so the submission comes back stale. If a chosen theme has left the list, that's
        // why, not another tab.
        const fresh =
          err instanceof StaleVersion && chosen.length > 0
            ? await refreshThemes()
            : null;
        const gone =
          fresh &&
          chosen.some(
            (id) => !fresh.some((c) => c.themes.some((t) => t.id === id)),
          );
        if (gone) {
          chooseThemesAgain('Themes have changed, please choose again');
        } else {
          setProblem(
            'Your story was changed in another tab or window. Check it, then submit again.',
          );
        }
      } else if (restarting !== undefined) {
        // The database restarting: named, with when to try again (Joel, 2026-11-09).
        setProblem(restartingProblem(err, restarting, 'Your story is saved.'));
      } else if (isSystemError(err)) {
        // On our side (no answer, a server error, a technical refusal): only the plain message
        // (Joel, 2026-11-09).
        setProblem(ourSideProblem(err, 'Your story is saved.'));
      } else if (err instanceof ApiUserProblem) {
        const p = err.problem as ApiUserProblem['problem'] & {
          availableAt?: string;
        };
        if (p.code === 'weekly_submission_limit_reached' && p.availableAt) {
          // The numbers on the page were stale: the server's answer says it, and they follow.
          refreshLimits();
          setProblem(
            `You’ve sent as many stories for review as you can this week. Your story is saved as a draft: you can submit it from ${formatWhen(new Date(p.availableAt))}.`,
          );
        } else if (p.code === 'story_text_too_short') {
          setProblem(
            <>
              Your story needs at least{' '}
              {limits.storyText.min.toLocaleString('en-GB')} characters to be
              submitted.{' '}
              <button
                type="button"
                className={textLinkVariants({ kind: 'standalone' })}
                onClick={() => onEdit('write')}
              >
                Keep writing
              </button>
            </>,
          );
        } else if (
          p.code === 'story_text_too_long' ||
          p.code === 'theme_count'
        ) {
          // The limits in force apply to every submission (Joel, 2026-10-30): the server's
          // message says which limit and its value; the person edits the draft, then submits.
          const tooLong = p.code === 'story_text_too_long';
          setProblem(
            <>
              {plainMessage(
                err,
                tooLong
                  ? 'Your story is longer than the current limit. Shorten it, then submit.'
                  : `${themeRule(limits.themes.min, limits.themes.max)}, then submit.`,
              )}{' '}
              <button
                type="button"
                className={textLinkVariants({ kind: 'standalone' })}
                onClick={() => onEdit(tooLong ? 'write' : 'details')}
              >
                {tooLong ? 'Shorten it' : 'Change themes'}
              </button>
            </>,
          );
        } else if (
          p.code === 'media_not_uploaded' ||
          p.code === 'media_failed' ||
          p.code === 'media_over_limit'
        ) {
          setProblem(
            <>
              {plainMessage(
                err,
                `Your ${NOUN[draft.format]} isn’t ready to submit yet.`,
              )}{' '}
              <button
                type="button"
                className={textLinkVariants({ kind: 'standalone' })}
                onClick={() => onEdit('write')}
              >
                Go to your upload
              </button>
            </>,
          );
        } else if (p.code === 'image_not_uploaded') {
          setProblem(
            <>
              {plainMessage(err, 'Your picture hasn’t finished uploading.')}{' '}
              <button
                type="button"
                className={textLinkVariants({ kind: 'standalone' })}
                onClick={() => onEdit('write')}
              >
                Go to your picture
              </button>
            </>,
          );
        } else if (p.code === 'themes_changed') {
          // A chosen theme was deleted meanwhile. The list is read again and the person
          // chooses again (useDraft clears the choice when a save says so; here, submit did).
          void refreshThemes();
          chooseThemesAgain(
            plainMessage(err, 'Themes have changed, please choose again'),
          );
        } else {
          setProblem(
            plainMessage(
              err,
              'Your story couldn’t be submitted. Please try again.',
            ),
          );
        }
      } else {
        setProblem('Your story couldn’t be submitted. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  const row = (
    label: string,
    value: React.ReactNode,
    edit: Step,
    empty = false,
  ) => (
    <SummaryRow
      label={label}
      value={value}
      action={empty ? 'Add' : 'Change'}
      onAction={() => onEdit(edit)}
    />
  );
  // An empty optional answer is grey; an empty required one (Themes) is in the warning colour,
  // since submit asks for it.
  const none = (words: string, required = false) => (
    <span
      className={textVariants({
        size: 'inherit',
        tone: required ? 'warning' : 'quiet',
      })}
    >
      {words}
    </span>
  );
  const description = f.description.trim();
  const fileKind = draft.format === 'video' ? 'Video' : 'Audio file';

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <StepHeading heading={heading}>Review and submit</StepHeading>
      <dl className="border-t border-border">
        {row('Title', <span id="review-title">{f.title}</span>, 'write')}
        {row('Name shown', f.bylineName.trim() || 'Anonymous', 'details')}
        {row(
          'Description',
          description || none('None added (optional)'),
          'details',
          !description,
        )}
        {row(
          'Themes',
          themeNames.length > 0 ? (
            <ul className="flex flex-wrap gap-1.5" data-review-themes="">
              {themeNames.map((name) => (
                <li key={name} className="max-w-full">
                  <Tag>{name}</Tag>
                </li>
              ))}
            </ul>
          ) : (
            none('None chosen', true)
          ),
          'details',
          themeNames.length === 0,
        )}
        {draft.format === 'written'
          ? row(
              'Your story',
              <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">
                {f.body}
              </p>,
              'write',
            )
          : row(
              `Your ${NOUN[draft.format]}`,
              <>
                {mediaState === 'done' &&
                  (own && !media?.playbackUrl ? (
                    // Still with the video host: one calm line.
                    <Uploaded name={mediaFile} format={draft.format} />
                  ) : (
                    // Ready: the player, as before; or the story is still being read.
                    <>
                      {own && <OwnMediaPreview story={own} />}
                      <Attached kind={fileKind} name={mediaFile} first={!own} />
                    </>
                  ))}
                {(mediaState === 'failed' || mediaState === 'unconfirmed') && (
                  <NotAttached
                    action="Go to your upload"
                    onAction={() => onEdit('write')}
                  >
                    {mediaState === 'failed'
                      ? `We couldn’t read that ${NOUN[draft.format]} file. Please upload it again, or try another file.`
                      : `Your ${NOUN[draft.format]} may not have finished uploading. We’ll check when you submit.`}
                  </NotAttached>
                )}
              </>,
              'write',
            )}
        {picture &&
          row(
            draft.format === 'video' ? 'Thumbnail' : 'Picture',
            <>
              <div
                data-review-picture=""
                className="w-30 overflow-hidden rounded-lg bg-surface"
                style={{ aspectRatio: `${picture.width} / ${picture.height}` }}
              >
                {picture.url && (
                  // A signed link, at a size already known.
                  <img
                    src={picture.url}
                    alt={`Your ${draft.format === 'video' ? 'thumbnail' : 'picture'}`}
                    width={picture.width}
                    height={picture.height}
                    className="block h-full w-full object-cover"
                  />
                )}
              </div>
              {pictureState === 'done' ? (
                <Attached
                  kind={draft.format === 'video' ? 'Thumbnail' : 'Picture'}
                  name={pictureFile}
                />
              ) : (
                <NotAttached
                  action="Go to your picture"
                  onAction={() => onEdit('write')}
                >
                  Your {draft.format === 'video' ? 'thumbnail' : 'picture'}{' '}
                  hasn’t finished uploading.
                </NotAttached>
              )}
            </>,
            'write',
          )}
      </dl>
      {storyId && (
        // A link (it navigates), shown as a button so it's plainly clickable (Joel, 2026-11-14).
        <a
          href={previewHref(storyId)}
          target="_blank"
          rel="noopener"
          data-preview-button=""
          className={`${buttonVariants({ variant: 'outline', wrap: true })} mt-4 gap-3`}
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden="true"
            className="size-5 shrink-0 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]"
          >
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
          <span className="flex flex-col text-left">
            <span>See your story preview</span>
            <Text as="span" size="small" tone="quiet" weight="regular">
              Opens in a new tab
            </Text>
          </span>
        </a>
      )}
      <div className="mt-6 flex flex-col gap-3">
        <Text size="small" tone="quiet">
          You’ve agreed to your stories being published on heisreal.today once a
          moderator approves them (our testimony consent).
        </Text>
        {alreadyShared && (
          <Text data-shared="" size="small" tone="quiet">
            You’ve already allowed us to share this story on social media.
          </Text>
        )}
        {offerSharing && sharing && (
          <div
            data-sharing-box={sharing.version}
            className="sm:rounded-xl sm:border sm:border-border sm:p-4"
          >
            <Heading level={3} size="sub" className="mb-2">
              Sharing on social media{' '}
              <Text as="span" size="inherit" tone="quiet" weight="regular">
                (optional)
              </Text>
            </Heading>
            {changes && changes.length > 0 && (
              <Redline
                items={changes}
                label="What changed in the social media sharing consent"
                className="mb-3"
              />
            )}
            <section
              aria-label={`Social media sharing consent, version ${sharing.version}`}
              tabIndex={0}
              className="mb-3 max-h-[40svh] overflow-y-auto rounded-lg bg-raised px-3 py-3 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:px-4"
            >
              <LegalHtml html={sharing.html} />
            </section>
            <Checkbox
              card
              checked={social}
              onChange={(e) => setSocial(e.target.checked)}
              disabled={!!kept}
              aria-describedby={kept ? 'social-kept' : undefined}
            >
              I agree to He Is Real Today sharing this story on social media, as
              set out above.{' '}
              <Text as="span" size="inherit" tone="quiet">
                (Optional, for this story only.)
              </Text>
            </Checkbox>
            {kept && (
              <Text id="social-kept" size="small" tone="quiet" className="mt-2">
                Kept as you sent it, until we know whether your story was
                submitted.
              </Text>
            )}
            <PrivacyNoticeLink className="mt-2" />
          </div>
        )}
      </div>
      {waiting && (
        <Quiet className="mt-4">
          <SubmissionsLeft limits={limits} id="submit-waiting" />
        </Quiet>
      )}
      {problem && (
        <Text role="alert" tone="danger" className="mt-4">
          {problem}
        </Text>
      )}
      {draft.status === 'conflict' && (
        <div className="mt-4">
          <DraftConflict draft={draft} />
        </div>
      )}
      <Actions>
        <div className="flex flex-col-reverse gap-3 sm:flex-row">
          <button
            type="button"
            className={secondary}
            onClick={() => onEdit('details')}
          >
            Back
          </button>
          <SaveAndExitButton
            exit={{ exiting: savingDraft, saveAndExit: saveAsDraft }}
            saving={draft.status === 'saving'}
            disabled={busy}
          />
        </div>
        <button
          type="submit"
          className={primary}
          disabled={busy || waiting || savingDraft}
          aria-describedby={waiting ? 'submit-waiting' : undefined}
        >
          {busy ? 'Submitting…' : 'Submit for review'}
        </button>
      </Actions>
      <Text size="small" tone="quiet" className="mt-4">
        Our team reads every story before it’s published.
      </Text>
    </form>
  );
}

/**
 * An attached file's confirmation on "Review and submit" (Joel, 2026-11-14): a tick and "Video
 * attached", with the file's name when this tab knows it (names are never stored at the server).
 */
function Attached({
  kind,
  name,
  first = false,
}: {
  kind: string;
  name: string | null;
  /** First in its row: no gap above, so it lines up with the row's label. */
  first?: boolean;
}) {
  return (
    <p
      data-attached=""
      className={`${first ? '' : 'mt-2'} flex items-start gap-2`}
    >
      <Tick />
      <span>
        <Text as="span" size="inherit" weight="bold">
          {kind} attached
        </Text>
        {name && (
          <Text
            as="span"
            size="small"
            tone="quiet"
            className="block [overflow-wrap:anywhere]"
          >
            {name}
          </Text>
        )}
      </span>
    </p>
  );
}

/**
 * One answer on "Review and submit" (Joel 2026-11-22; GOV.UK "Check answers"): label,
 * answer and its link on one line on wider screens, label and link above the answer on phones.
 * The link keeps a 44 px tap area that reaches past its line (negative margin), so its word lines
 * up with the label's first line instead of floating in the middle of the tap area. The link is
 * the row's second `dd`, as GOV.UK does, with its full name ("Change title", "Add description").
 */
function SummaryRow({
  label,
  value,
  action,
  onAction,
}: {
  label: string;
  value: React.ReactNode;
  action: 'Change' | 'Add';
  onAction: () => void;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 border-b border-border py-3 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
      <Text as="dt" size="small" tone="quiet">
        {label}
      </Text>
      <dd className="col-span-2 row-start-2 [overflow-wrap:anywhere] sm:col-span-1 sm:col-start-2 sm:row-start-1">
        {value}
      </dd>
      <dd className="col-start-2 row-start-1 sm:col-start-3">
        <button
          type="button"
          className={cn(
            textLinkVariants({ kind: 'standalone' }),
            textVariants({ size: 'small' }),
            '-my-3 justify-end py-3',
          )}
          aria-label={`${action} ${label.toLowerCase()}`}
          onClick={onAction}
        >
          {action}
        </button>
      </dd>
    </div>
  );
}

/**
 * A video or audio file the host is still processing, on "Review and submit" (Joel
 * 2026-11-22): one status line, a tick, the file's name when this tab knows it, and that its
 * preview comes later. No empty player box.
 */
function Uploaded({
  name,
  format,
}: {
  name: string | null;
  format: 'video' | 'audio';
}) {
  return (
    <p data-media-status={format} className="flex items-start gap-2">
      <Tick />
      <span>
        {name && (
          <Text
            as="span"
            size="inherit"
            weight="bold"
            className="block [overflow-wrap:anywhere]"
          >
            {name}
          </Text>
        )}
        <Text as="span" size="small" tone="quiet" className="block">
          Uploaded. Its preview will be ready later.
        </Text>
      </span>
    </p>
  );
}

function Tick() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="mt-0.5 size-5 shrink-0 fill-none stroke-brand stroke-[2.5] [stroke-linecap:round] [stroke-linejoin:round]"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="m7.5 12.5 3 3 6-6.5" />
    </svg>
  );
}

/**
 * On "Review and submit", a file not confirmed as attached (Codex, PR 228): no tick, what's
 * wrong or unknown (submit's own words), and the way back to the upload step.
 */
function NotAttached({
  action,
  onAction,
  children,
}: {
  action: string;
  onAction: () => void;
  children: React.ReactNode;
}) {
  return (
    <Notice kind="warning" as="p" data-not-attached="" className="mt-2">
      {children}{' '}
      <button
        type="button"
        className={textLinkVariants({ kind: 'standalone' })}
        onClick={onAction}
      >
        {action}
      </button>
    </Notice>
  );
}

function DoneStep({ heading }: { heading: HeadingRef }) {
  return (
    <div className="text-center">
      <StepHeading heading={heading}>
        Thank you for sharing your story
      </StepHeading>
      <Text tone="quiet" className="mb-6">
        It’s waiting for review. Our team reads every story before it goes on
        the site.
      </Text>
      <div className="flex flex-col justify-center gap-3 sm:flex-row">
        <a href="/stories" className={primary}>
          Read other stories
        </a>
        <a href="/" className={secondary}>
          Home
        </a>
      </div>
    </div>
  );
}
