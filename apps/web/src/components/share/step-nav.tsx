import { useCallback, useEffect, useRef, useState } from 'react';
import { Text } from '@heisreal/web-ui';
import { ourSideProblem } from '@/components/errors/problem';
import type { ShareApi, StoryFormat, StoryPicture } from './share-api';
import {
  type ShownStep,
  type Step,
  STEP_LABELS,
  stepLabel,
} from './share-steps';
import type { PictureGate } from './story-picture';
import type { Draft } from './use-draft';

/**
 * The step showing, the draft and each step's checks as of the latest render: a step chosen at
 * the top decides again from these after waiting for a save, as the person may have chosen
 * another file or moved on meanwhile.
 */
interface Live {
  step: Step;
  generation: number;
  complete: (s: Step) => boolean;
}

/** The step showing, and moving between steps (Continue, Back, or a step at the top). */
export function useStepNav() {
  const [step, setStep] = useState<Step>('choose');
  /** The step now, for work that waited (not as of the render that started it). */
  const showing = useRef(step);
  showing.current = step;
  /** A step to show its Continue checks' messages (the steps at the top stopped there). */
  const [checks, setChecks] = useState<{ step: Step; n: number }>({
    step: 'choose',
    n: 0,
  });
  /** A step chosen at the top couldn't be checked (the story couldn't be read). */
  const [navProblem, setNavProblem] = useState<React.ReactNode>(null);
  /** The person has moved from the first step shown. */
  const moved = useRef(false);
  const live = useRef<Live | null>(null);
  /** Counts the steps chosen at the top: a newer choice drops an older one still waiting. */
  const chosen = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  // Each step's heading takes focus, so keyboard and screen-reader users start at its top.
  useEffect(() => {
    if (!moved.current) return;
    heading.current?.focus();
    heading.current?.scrollIntoView({ block: 'start' });
  }, [step]);

  const go = useCallback((next: Step) => {
    // Any step change (Continue, Back, a step at the top) drops a step chosen at the top that is
    // still waiting: coming back to the same step mustn't let its old answer through (Codex #212,
    // round 3).
    chosen.current += 1;
    moved.current = true;
    setNavProblem(null);
    setStep(next);
  }, []);
  /** Changes when the steps at the top stopped at this step: it shows what's missing. */
  const checksFor = (s: Step) => (checks.step === s ? checks.n : 0);
  return {
    step,
    showing,
    setStep,
    go,
    moved,
    navProblem,
    setNavProblem,
    setChecks,
    checksFor,
    live,
    chosen,
    heading,
  };
}

export type StepNavState = ReturnType<typeof useStepNav>;

/**
 * The steps shown, in order: the consent step only when it's asked for, the Title step only for a
 * video or audio story.
 */
export function stepOrder(askConsent: boolean, format: StoryFormat) {
  const steps = (Object.keys(STEP_LABELS) as ShownStep[]).filter(
    (s) =>
      (s !== 'consent' || askConsent) &&
      (s !== 'title' || format !== 'written'),
  );
  const at = (s: Step) => steps.indexOf(s as ShownStep);
  const after = (s: Step): Step => steps[at(s) + 1] ?? 'done';
  const before = (s: Step): Step => steps[Math.max(0, at(s) - 1)];
  return { steps, at, after, before };
}

export type StepOrder = ReturnType<typeof stepOrder>;

export interface StepChoice {
  nav: StepNavState;
  order: StepOrder;
  /** The agree-again screen is open: the steps at the top wait. */
  agreeing: boolean;
  draft: Draft;
  picture: PictureGate;
  calls: ShareApi;
  /** Whether a step's Continue would go on now. */
  complete: (s: Step) => boolean;
}

/**
 * A step chosen at the top (Joel, 2026-11-10): any earlier one at once (drafts already save;
 * an upload under way just stops); a later one only past steps whose
 * Continue checks pass, else the first that still needs something, with its usual message.
 */
export async function goToStep(target: Step, c: StepChoice): Promise<void> {
  const { nav, order, draft, picture } = c;
  const { step } = nav;
  if (c.agreeing || target === step) return;
  nav.setNavProblem(null);
  const mine = ++nav.chosen.current;
  const origin = { step, generation: draft.generation };
  const from = order.at(step);
  const to = order.at(target);
  if (to < from) {
    nav.go(target);
    return;
  }
  const between = order.steps.slice(from, to);
  /** Where the steps' checks stop now (the latest render's), or null to stay with a message. */
  const decide = (check: (s: Step) => boolean) => {
    const stuck = between.find((s) => !check(s));
    if (stuck === step) {
      nav.setChecks((n) => ({ step, n: n.n + 1 }));
      return null;
    }
    return { stuck, next: stuck ?? target };
  };
  const first = decide(c.complete);
  if (!first) return;
  const passed = order.steps.slice(from, order.at(first.next));
  if (!(await savePassed(passed, draft, picture))) return;
  const read = await readPicture(step, passed, c);
  // While it saved, the person may have chosen another file, changed a step, moved on or
  // chosen another step: the choice is dropped, or decided again from what's on screen now.
  const now = nav.live.current;
  if (
    mine !== nav.chosen.current ||
    !now ||
    now.step !== origin.step ||
    now.generation !== origin.generation
  )
    return;
  if (read.unread) {
    nav.setNavProblem(ourSideProblem(read.because));
    return;
  }
  if (read.stored !== undefined) picture.stored(read.stored);
  const then = decide(now.complete);
  if (!then) return;
  const { stuck, next } = then;
  if (stuck) nav.setChecks((n) => ({ step: stuck, n: n.n + 1 }));
  nav.go(next);
}

/**
 * As each step's Continue does: the draft is saved before going on past it, and past the
 * upload step only once its picture is added (#211's rules). False to stay.
 */
async function savePassed(
  passed: Step[],
  draft: Draft,
  picture: PictureGate,
): Promise<boolean> {
  if (passed.includes('write')) return picture.ready(draft.flush);
  if (passed.includes('title') || passed.includes('details'))
    return draft.flush();
  return true;
}

/**
 * Past the upload step from another one, its panel isn't here to say what its picture is:
 * the story's own is read (one whose file never arrived still holds the step back; one only
 * chosen on this device went with the step).
 */
async function readPicture(
  step: Step,
  passed: Step[],
  c: StepChoice,
): Promise<{
  stored?: StoryPicture | null;
  unread?: boolean;
  because?: unknown;
}> {
  const id = c.draft.current().draftId;
  if (step === 'write' || !passed.includes('write') || !id) return {};
  try {
    return { stored: (await c.calls.story(id)).image };
  } catch (err) {
    return { unread: true, because: err };
  }
}

/** The steps at the top: each one can be chosen (goToStep says where that goes). */
export function StepNav({
  steps,
  step,
  format,
  disabled,
  onChoose,
}: {
  steps: ShownStep[];
  step: Step;
  format: StoryFormat;
  disabled: boolean;
  onChoose: (s: Step) => void;
}) {
  return (
    <nav aria-label="Steps" className="mb-8">
      <Text
        as="ol"
        size="small"
        className="flex flex-wrap justify-center gap-x-1 gap-y-1"
      >
        {steps.map((s, i) => {
          const current = s === step;
          const done = steps.indexOf(step as ShownStep) > i;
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
                disabled={disabled}
                onClick={() => onChoose(s)}
                className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 underline-offset-4 hover:underline disabled:no-underline ${look}`}
              >
                {i + 1}. {stepLabel(s, format)}
                {done && <span className="sr-only"> (done)</span>}
              </button>
            </li>
          );
        })}
      </Text>
    </nav>
  );
}
