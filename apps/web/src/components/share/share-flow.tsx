'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Card, Text } from '@heisreal/web-ui';
import { AgreementStep } from '@/components/consent/agreement-step';
import { backWithoutAgreeing } from '@/components/consent/consent-prompts';
import { type Account, type ApiUser, ApiUserProblem } from '@/lib/api-user';
import type { ShareLegal } from '@/lib/share-legal';
import { AGREEMENT_KEY, AgreeAgainScreen, useAgreeAgain } from './agree-again';
import { ChooseStep, type NotOpened } from './choose-step';
import { DetailsStep } from './details-step';
import { DoneStep } from './done-step';
import {
  DraftMissing,
  LoadFailed,
  LoadingStory,
  SignInFirst,
  TermsFirst,
} from './flow-screens';
import { MediaStep, useChosenVideo } from './media-step';
import { PrepareStep } from './prepare-step';
import { ReviewStep } from './review-step';
import {
  type MyStory,
  shareApi,
  type SubmissionLimits,
  type ThemeCategory,
} from './share-api';
import { Limits, type Step } from './share-steps';
import { stepComplete } from './step-checks';
import { Actions, secondary, StepHeading } from './step-layout';
import { goToStep, StepNav, stepOrder, useStepNav } from './step-nav';
import { LeaveGuardProvider, useLeaveGuard } from './recorder/leave-guard';
import { toTermsKeepingWords, useShareOpen } from './leave-warning';
import { usePictureGate } from './story-picture';
import { failure } from './submit-problems';
import { UnsentNotice } from './unsent-notice';
import type { FileState } from './upload-panel';
import { AgreeAgain } from './upload-request';
import { useDraft } from './use-draft';
import { UnsavedChanges } from './unsaved-changes';
import { WriteStep } from './write-step';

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
 *
 * This file holds the flow: what's loaded, the step showing and how steps hand over. Each step is
 * its own file (`*-step.tsx`); moving between steps is step-nav.tsx.
 */

export type ShareAuth =
  | { state: 'loading' }
  | { state: 'signed-out' }
  /** `owner`: the person's Clerk user id (scopes what's kept in the tab). */
  | { state: 'signed-in'; api: ApiUser; owner: string };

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
  if (auth.state === 'signed-out') return <SignInFirst />;
  // A new person starts afresh (nothing of the previous one's carries over).
  // The recorder's "Leave without your recording?" (BR6) covers the whole flow.
  return (
    <LeaveGuardProvider key={auth.owner}>
      <SignedInFlow api={auth.api} owner={auth.owner} legal={legal} />
    </LeaveGuardProvider>
  );
}

/**
 * The step a draft opens at, from what `draft.load` answered: its upload or writing step, "Thank
 * you" when it was submitted meanwhile, or none when the load was overtaken (`null`).
 */
const openAt = (editable: boolean | null): Step | null =>
  editable === null ? null : editable ? 'write' : 'done';

type Loaded =
  | { state: 'loading' }
  | { state: 'failed' }
  | {
      state: 'ready';
      account: Account;
      limits: SubmissionLimits;
      themes: ThemeCategory[];
      drafts: MyStory[];
      askConsent: boolean;
    };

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
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const nav = useStepNav();
  const { step, setStep, go, moved } = nav;
  const guard = useLeaveGuard();
  useShareOpen(draft.openAs);
  /** Where to go back to after the consent step, when a save or submission asked for it. */
  const resumeAt = useRef<Step | null>(null);
  /** The draft id this visit's address holds (?draft=…), so it's written only when it changes. */
  const addressed = useRef<string | null>(null);
  /**
   * New stories being started (`newStory`): until the last draft is put away, the address keeps
   * no draft's id (it would still read the last draft's, while its unsaved edits save).
   */
  const resetting = useRef(0);
  /** Steps on with each `start`: an earlier one still waiting leaves the page to the latest. */
  const visit = useRef(0);
  /** A story is under way (started, or a draft carried on): the steps after Choose can open. */
  const [started, setStarted] = useState(false);
  // The upload step's file and picture, kept here so the steps at the top can tell whether that
  // step is complete while another one is showing (its panels report them).
  const [file, setFile] = useState<FileState>('none');
  const chosen = useChosenVideo();
  const { forget: forgetVideo } = chosen;
  const picture = usePictureGate(
    draft.format === 'video' ? 'thumbnail' : 'picture',
  );
  const [missingDraft, setMissingDraft] = useState(false);
  /**
   * A draft from "Your drafts" that didn't open (REQ-SHR-168): the usual message under it, and
   * its Continue tries again.
   */
  const [notOpened, setNotOpened] = useState<NotOpened | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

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

  const { startNew } = draft;
  /**
   * A new story (in `format`, or written), the open draft saved and put away first. Answers
   * false, changing nothing, when something else opened meanwhile.
   *
   * Always a new story for now, whatever the open draft's format: whether starting the open
   * draft's own format carries it on instead is the owner's question BR24 (that would be a check
   * of `draft.format` against `format` here, before `startNew`).
   */
  const newStory = useCallback(
    async (format?: Parameters<typeof startNew>[0]) => {
      resetting.current++;
      try {
        if (!(await startNew(format))) return false;
        // The address no longer names the draft before (a reload, and the consent step, read it).
        addressed.current = null;
        const url = new URL(window.location.href);
        if (url.searchParams.has('draft')) {
          url.searchParams.delete('draft');
          window.history.replaceState(window.history.state, '', url);
        }
        return true;
      } finally {
        resetting.current--;
      }
    },
    [startNew],
  );

  const start = useCallback(async () => {
    const mine = ++visit.current;
    // Read before anything else runs: the page can come back from an earlier visit with its
    // last story still on it (Next keeps a page's state between visits), and only the address
    // says whether this visit carries on a draft (?draft=…) or starts at Choose.
    const id = new URLSearchParams(window.location.search).get('draft');
    addressed.current = id;
    // Put away first, so the drafts listed have its last edits.
    const fresh = id ? null : newStory();
    setLoaded({ state: 'loading' });
    setStep('choose');
    setStarted(false);
    setFile('none');
    forgetVideo();
    resetPicture();
    setMissingDraft(false);
    setNotOpened(null);
    try {
      await fresh;
      if (visit.current !== mine) return;
      const [account, limits, themes, drafts] = await Promise.all([
        calls.account(),
        calls.limits(),
        calls.themes(),
        calls.openDrafts(),
      ]);
      if (visit.current !== mine) return;
      // Plan 4e: the testimony consent first, unless they agreed to its latest version.
      const askConsent = !account.testimonyConsent.upToDate;
      const read = { account, limits, themes, drafts, askConsent };
      // Resuming a draft (?draft=…, kept in the address after it was created).
      if (id && account.termsOfUse.upToDate) {
        if (askConsent) setStep('consent');
        else {
          try {
            // "Loading" stays until the draft is read, so the first step never shows before it
            // (REQ-SHR-171). Already submitted (a lost answer that went through): say so.
            const next = openAt(await draft.load(id));
            if (visit.current !== mine) return;
            setStarted(true);
            if (next) setStep(next);
          } catch (err) {
            if (visit.current !== mine) return;
            // Not theirs, or gone: nothing to retry; offer a new story instead.
            if (!(err instanceof ApiUserProblem && err.status === 404))
              throw err;
            window.history.replaceState(window.history.state, '', '/share');
            setMissingDraft(true);
          }
        }
      }
      setLoaded({ state: 'ready', ...read });
    } catch {
      if (visit.current === mine) setLoaded({ state: 'failed' });
    }
  }, [calls, newStory, forgetVideo]);

  useEffect(() => {
    if (!visit.current || !backWithoutAgreeing()) void start(); // else left as it was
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
  // own page, coming back to this draft. The draft stays in this tab meanwhile.
  const askAgreement = useCallback(
    async (which: 'testimony-consent' | 'terms-of-use', from: Step) => {
      if (which === 'terms-of-use') {
        toTermsKeepingWords();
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

  // An upload refused until the person agrees: the agree-again screen over the step.
  const again = useAgreeAgain(calls, heading);
  const { agreeing } = again;

  // The draft's id in the address once it exists, so a reload resumes it. Only when the id
  // changes: coming back to the page by a link to /share starts at Choose, not at the last draft.
  useEffect(() => {
    // The id now: a visit that starts afresh has just put the last draft away (`start`).
    const id = draft.current().draftId;
    if (!id || resetting.current || addressed.current === id) return;
    addressed.current = id;
    const url = new URL(window.location.href);
    if (url.searchParams.get('draft') === id) return;
    url.searchParams.set('draft', id);
    window.history.replaceState(window.history.state, '', url);
  }, [draft.draftId]);

  if (loaded.state === 'loading') return <LoadingStory />;
  if (missingDraft) return <DraftMissing />;
  if (loaded.state === 'failed') {
    return <LoadFailed onRetry={() => void start()} />;
  }
  const { account, limits, themes, drafts, askConsent } = loaded;
  if (!account.termsOfUse.upToDate) return <TermsFirst />;

  const order = stepOrder(askConsent);
  const { after, before } = order;
  /** A new story or another draft: nothing of the last one's upload step carries over. */
  const startStory = () => {
    setStarted(true);
    setFile('none');
    chosen.forget();
    picture.reset();
  };
  /**
   * Opens draft `id` from "Your drafts" (or after the consent step). Not theirs, or gone: says so
   * and offers a new story. Any other failure: back on Choose, the usual message under that draft
   * (REQ-SHR-168); its Continue tries again.
   */
  const openDraft = async (id: string) => {
    setNotOpened(null);
    let editable: boolean | null;
    try {
      editable = await draft.load(id);
    } catch (err) {
      if (err instanceof ApiUserProblem && err.status === 404) {
        window.history.replaceState(window.history.state, '', '/share');
        setMissingDraft(true);
      } else {
        setNotOpened({ id, problem: failure(err) });
        go('choose');
      }
      return;
    }
    const next = openAt(editable);
    if (next) {
      startStory();
      go(next);
    }
  };
  const complete = (s: Step) =>
    stepComplete(s, {
      started,
      consented: account.testimonyConsent.upToDate,
      format: draft.format,
      fields: draft.fields,
      file,
      picturePending: picture.pending,
      limits,
    });
  nav.live.current = { step, generation: draft.generation, complete };
  const goTo = (target: Step) =>
    goToStep(target, {
      nav,
      order,
      agreeing: !!agreeing,
      draft,
      picture,
      calls,
      complete,
    });

  /** The step showing, with what moves it on. */
  const view = (): React.ReactNode => {
    switch (step) {
      case 'choose':
        return (
          <ChooseStep
            heading={heading}
            drafts={drafts}
            notOpened={notOpened}
            onStart={async (format) => {
              setNotOpened(null);
              if (!(await newStory(format))) return;
              startStory();
              go(after('choose'));
            }}
            onContinue={async (id) => {
              if (askConsent) {
                startStory();
                setNotOpened(null);
                window.history.replaceState(null, '', `/share?draft=${id}`);
                go('consent');
                return;
              }
              await openDraft(id);
            }}
          />
        );
      case 'consent':
        return (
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
              // Agreed once for the account (REQ-CON-012): nothing later in this visit asks again
              // (REQ-SHR-003), until a save says a newer version needs agreeing (`askAgreement`).
              setLoaded({
                ...loaded,
                account: { ...account, testimonyConsent },
                askConsent: false,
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
              if (id && id !== draft.draftId) await openDraft(id);
              else go(after('consent'));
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
        );
      case 'prepare':
        return (
          <PrepareStep
            heading={heading}
            format={draft.format}
            onNext={() => go(after('prepare'))}
            onBack={() => go(before('prepare'))}
          />
        );
      case 'write':
        return draft.format === 'written' ? (
          <WriteStep
            heading={heading}
            draft={draft}
            calls={calls}
            owner={owner}
            picture={picture}
            checks={nav.checksFor('write')}
            onNext={() => go(after('write'))}
            onBack={() => go(before('write'))}
          />
        ) : (
          <MediaStep
            heading={heading}
            draft={draft}
            calls={calls}
            owner={owner}
            file={file}
            setFile={setFile}
            picture={picture}
            chosen={chosen}
            checks={nav.checksFor('write')}
            refreshLimits={refreshLimits}
            onNext={() => go(after('write'))}
            onBack={() => guard.ask(() => go(before('write')))}
          />
        );
      case 'details':
        return (
          <DetailsStep
            heading={heading}
            draft={draft}
            themes={themes}
            checks={nav.checksFor('details')}
            onNext={() => go(after('details'))}
            onBack={() => go(before('details'))}
          />
        );
      case 'review':
        return (
          <ReviewStep
            heading={heading}
            draft={draft}
            owner={owner}
            themes={themes}
            sharing={legal.sharing}
            calls={calls}
            onAgreementNeeded={(which) => void askAgreement(which, 'review')}
            refreshLimits={refreshLimits}
            refreshThemes={reloadThemes}
            onEdit={(s) => go(s)}
            onDone={() => go('done')}
          />
        );
      case 'done':
        return <DoneStep heading={heading} />;
    }
  };

  return (
    <Limits.Provider value={limits}>
      <div>
        {step !== 'done' && (
          <StepNav
            steps={order.steps}
            step={step}
            format={draft.format}
            disabled={!!agreeing}
            onChoose={(s) => guard.ask(() => void goTo(s))}
          />
        )}
        {nav.navProblem && (
          <Text role="alert" tone="danger" className="mb-6 text-center">
            {nav.navProblem}
          </Text>
        )}
        {step !== 'done' && draft.status !== 'submitted' && (
          <UnsavedChanges kept={draft.kept} className="mb-6" />
        )}
        <Card className="p-[16px] sm:p-8">
          {agreeing && (
            <AgreeAgainScreen
              agreeing={agreeing}
              heading={again.agreeHeading}
              owner={owner}
              api={api}
              onAgreed={(state) => {
                setLoaded({
                  ...loaded,
                  account: {
                    ...account,
                    [AGREEMENT_KEY[agreeing.which]]: state,
                  },
                });
                again.settle(true);
              }}
              onBack={() => again.settle(false)}
            />
          )}
          <div hidden={!!agreeing}>
            {step === after('choose') && <UnsentNotice unsent={draft.unsent} />}
            <AgreeAgain.Provider value={again.agreeAgain}>
              {view()}
            </AgreeAgain.Provider>
          </div>
        </Card>
      </div>
    </Limits.Provider>
  );
}
