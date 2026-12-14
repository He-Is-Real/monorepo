'use client';

import { useRef, useState } from 'react';
import { holdOf, PREFIX, setShareItem } from '@/lib/share-storage';
import { type Photo, type Prepared, release } from './picture-file';
import type { StoryPicture } from './share-api';

/**
 * What the picture panel (image-panel.tsx) knows: where the person's picture stands (`Phase`),
 * the picture on the draft at the server as last known (`attached`), and what this tab keeps of
 * it. The panel's writes (picture-writes.ts) and its view (picture-view.tsx) share it.
 */

/**
 * `uploading`: being prepared or sent now; `unfinished`: chosen or on the story, its file not
 * there; `cropping`: a video's thumbnail being cut, not yet used (nothing uploaded).
 */
export type PictureState =
  'none' | 'uploading' | 'unfinished' | 'cropping' | 'done';

/** A picture on the story: its link (none until it can be read back), size and path, and whether its file arrived. */
export interface Shown {
  url: string | null;
  width: number;
  height: number;
  /** Its path at the server: what tells two pictures apart. */
  path: string;
  /** Whether its file is there (its PUT succeeded, or the story says so). */
  arrived: boolean;
  /** The chosen file's name, when this tab chose it (pictureName); null otherwise. */
  name: string | null;
}

export type Phase =
  | { at: 'idle' }
  | { at: 'reading' }
  /** `granted`: its grant went through (or may have), so it's on the draft. */
  | { at: 'preview'; picture: Prepared; granted: boolean }
  | { at: 'sending'; picture: Prepared }
  /** A video's thumbnail being cut; `before` is what Cancel goes back to. */
  | { at: 'cropping'; photo: Photo; before: Phase }
  | ({ at: 'done' } & Shown);

/** What the step is told about a phase. */
const stateOf = (phase: Phase): PictureState =>
  phase.at === 'done' && phase.arrived
    ? 'done'
    : phase.at === 'idle'
      ? 'none'
      : phase.at === 'cropping'
        ? 'cropping'
        : phase.at === 'reading' || phase.at === 'sending'
          ? 'uploading'
          : 'unfinished';

export const shownOf = (
  p: StoryPicture | null,
  name: (path: string) => string | null,
): Shown | null =>
  p
    ? {
        url: p.url,
        width: p.width,
        height: p.height,
        path: p.path,
        // null: api-user can't check (image uploads off), so nothing could be uploaded anyway.
        arrived: p.uploaded !== false,
        name: name(p.path),
      }
    : null;

/** The picture a phase shows, at its real size, with the chosen file's name when known. */
export function pictureOf(phase: Phase): {
  src: string | null;
  width: number;
  height: number;
  name: string | null;
} | null {
  if (phase.at === 'preview' || phase.at === 'sending') {
    return {
      src: phase.picture.url,
      width: phase.picture.width,
      height: phase.picture.height,
      name: phase.picture.file.name,
    };
  }
  if (phase.at === 'done') {
    return {
      src: phase.url,
      width: phase.width,
      height: phase.height,
      name: phase.name,
    };
  }
  return null;
}

/**
 * The chosen picture's file name, kept in this tab's storage per person and draft with the path it
 * was added as (Joel, 2026-11-14: show what was attached). Never sent to the server: after a
 * reload in another tab or on another device, no name is shown.
 */
const nameKey = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:picture-name:${draftId}`;
export function pictureName(
  owner: string,
  draftId: string,
  path: string,
): string | null {
  try {
    const kept = JSON.parse(
      window.sessionStorage.getItem(nameKey(owner, draftId)) ?? 'null',
    ) as { path: string; name: string } | null;
    return kept?.path === path ? kept.name : null;
  } catch {
    return null;
  }
}
export function keepPictureName(
  owner: string,
  draftId: string,
  kept: { path: string; name: string } | null,
) {
  try {
    if (kept)
      setShareItem(
        holdOf(owner),
        nameKey(owner, draftId),
        JSON.stringify(kept),
      );
    else window.sessionStorage.removeItem(nameKey(owner, draftId));
  } catch {
    // storage blocked: the name is shown while the panel is on the page only
  }
}

/** The panel's state, and the refs its writes read "now" rather than as of the last render. */
export function usePictureState(onState?: (state: PictureState) => void) {
  const [phase, setPhaseState] = useState<Phase>({ at: 'idle' });
  const phaseRef = useRef<Phase>(phase);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const tell = () => onStateRef.current?.(stateOf(phaseRef.current));
  /** The step hears of each phase as it's set, not a render later: its Continue checks it after waiting. */
  const setPhase = (next: Phase) => {
    phaseRef.current = next;
    setPhaseState(next);
    tell();
  };
  /** The picture on the draft at the server, as last known: what a removal takes off. */
  const [attached, setAttachedState] = useState<Shown | null>(null);
  const attachedRef = useRef<Shown | null>(null);
  const setAttached = (shown: Shown | null) => {
    attachedRef.current = shown;
    setAttachedState(shown);
  };
  /**
   * A picture granted (or maybe granted: no answer) whose file isn't there yet, and its path when
   * known: what "Try again" uploads again if the story still has it after a replacement is discarded.
   */
  const held = useRef<{ picture: Prepared; path: string | null } | null>(null);
  /** The picture the person chose, kept while another tab's picture is shown (replace it?). */
  const [pending, setPending] = useState<Prepared | null>(null);
  /** Whether the panel is still on the page (the step, the person and the draft it was made for). */
  const alive = useRef(true);
  /** Stops the picture's file on its way up when the panel leaves the page. */
  const sending = useRef<AbortController | null>(null);
  const [problem, setProblem] = useState<React.ReactNode>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** The blob: links this panel made, freed once nothing shows them and the draft hasn't them. */
  const blobs = useRef(new Set<string>());
  const fileInput = useRef<HTMLInputElement>(null);
  /** The photos this tab has for the thumbnail (never uploaded), freed once unused. */
  const photos = useRef(new Set<Photo>());
  /** The thumbnail on the story that was cut here, and from what: "Change how it's cropped". */
  const [cutFrom, setCutFrom] = useState<{ photo: Photo; path: string } | null>(
    null,
  );
  const cutFromRef = useRef(cutFrom);
  cutFromRef.current = cutFrom;
  /** Frees the photos nothing uses any more (the one being cut, or the one the thumbnail came from). */
  const tidy = (keep: (Photo | undefined)[]) => {
    for (const p of photos.current) {
      if (keep.includes(p)) continue;
      photos.current.delete(p);
      release(p);
    }
  };
  return {
    phase,
    phaseRef,
    setPhase,
    tell,
    attached,
    attachedRef,
    setAttached,
    held,
    pending,
    setPending,
    alive,
    sending,
    problem,
    setProblem,
    notice,
    setNotice,
    blobs,
    fileInput,
    photos,
    cutFrom,
    cutFromRef,
    setCutFrom,
    tidy,
  };
}

export type PictureStateOf = ReturnType<typeof usePictureState>;
