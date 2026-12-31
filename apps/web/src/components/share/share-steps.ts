'use client';

import { createContext, useContext } from 'react';
import type { StoryFormat, SubmissionLimits } from './share-api';

/**
 * The steps of the submit flow (share-flow.tsx), what each is called, and the limits every step
 * reads. Consent comes first: Choose → Your story and your data (only when the person hasn't
 * agreed to the latest testimony consent and sharing principles) → Prepare → Write (or Title, then
 * Upload) → Details → Review → done.
 */
export type Step =
  | 'choose'
  | 'consent'
  | 'prepare'
  /** A video or audio story's only: a written one's title is on its writing step. */
  | 'title'
  | 'write'
  | 'details'
  | 'review'
  | 'done';

/** A step the person can be shown at the top ("done" is not one). */
export type ShownStep = Exclude<Step, 'done'>;

export const STEP_LABELS: Record<ShownStep, string> = {
  choose: 'Choose',
  consent: 'Your data',
  prepare: 'Prepare',
  title: 'Title',
  write: 'Write',
  details: 'Details',
  review: 'Review',
};

/** A video or audio story's "write" step is its upload. */
export const stepLabel = (s: ShownStep, format: StoryFormat) =>
  s === 'write' && format !== 'written' ? 'Upload' : STEP_LABELS[s];

/** The step a story's title is on. */
export const titleStep = (format: StoryFormat): Step =>
  format === 'written' ? 'write' : 'title';

export const NOUN: Record<StoryFormat, string> = {
  written: 'story',
  video: 'video',
  audio: 'audio file',
};

/** What Share calls a story's body, whatever the story's type (BWF7). */
export const BODY_LABEL = 'Your story';

export type HeadingRef = React.RefObject<HTMLHeadingElement | null>;

/**
 * The limits an admin sets and the person's own (`GET /v1/account/limits`): the page
 * shows and checks these, never numbers of its own.
 */
export const Limits = createContext<SubmissionLimits | null>(null);

export function useLimits(): SubmissionLimits {
  const limits = useContext(Limits);
  if (!limits) throw new Error('the submit flow’s limits are loaded first');
  return limits;
}

/** The theme count rule in words, as api-user says it: "Choose 1–5 themes". */
export function themeRule(min: number, max: number): string {
  const themes = (n: number) => `${n} theme${n === 1 ? '' : 's'}`;
  if (min === max) return `Choose ${themes(max)}`;
  if (min === 0) return `Choose up to ${themes(max)}`;
  return `Choose ${min}–${max} themes`;
}
