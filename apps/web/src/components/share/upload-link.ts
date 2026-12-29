'use client';

import { plainProblem, restartingProblem } from '@/components/errors/problem';
import { useCallback, useState } from 'react';
import { ApiUserProblem, restartWait, StaleVersion } from '@/lib/api-user';
import {
  getShareItem,
  holdOf,
  PREFIX,
  removeShareItem,
  setShareItem,
} from '@/lib/share-storage';
import { timeByServer } from '@/lib/server-clock';
import type { UploadFormat } from './media-file';
import type { ShareApi, UploadRequest, UploadTarget } from './share-api';
import { sameFile, useUploadRequest } from './upload-request';
import type { StaleOutcome } from './use-draft';

/**
 * The link a video or audio file uploads with (upload-panel.tsx), and what this tab keeps of the
 * upload in its storage, per person and draft: the file's name, size and date (to know it
 * again), whether it finished, the current link, and when the link the upload began with ends.
 *
 * The same file carries on with the kept link while it lasts, then with a new one for the same
 * video (`resume`). Another file asks for a new video, once per request (upload-request.ts),
 * which replaces the draft's video (api-user deletes the old one at Bunny).
 *
 * Bunny drops an unfinished upload once the link it began with ends (tested at Bunny on 29
 * December 2026: a newer link doesn't extend it, but carries it on while the first is still
 * valid). So before `beganEndsAt` the upload carries on from where it stopped; from then on the
 * same video starts again from the beginning with a new link, and the page says so (#340).
 * Bunny also drops an upload after about 48 hours without activity: longer than any link.
 */

export interface Kept {
  name: string;
  size: number;
  lastModified: number;
  videoId: string;
  done: boolean;
  target: UploadTarget;
  /**
   * When the link the upload at Bunny began with ends: Bunny drops the unfinished upload then.
   * Missing in what an older page kept: the kept link's own end stands in for it.
   */
  beganEndsAt?: string;
}

/** A link for the file, and whether the upload starts again from the beginning. */
export interface Link {
  target: UploadTarget;
  draftId: string;
  /** Bunny dropped the unfinished upload (its first link ended): it starts again from zero. */
  fromStart?: boolean;
}

/** A link with less left than this is renewed before carrying on. */
const RENEW_MS = 5 * 60_000;

const keptKey = (owner: string, draftId: string) =>
  `${PREFIX}${owner}:upload:${draftId}`;
export function readKept(owner: string, draftId: string): Kept | null {
  try {
    return JSON.parse(
      getShareItem(keptKey(owner, draftId)) ?? 'null',
    ) as Kept | null;
  } catch {
    return null;
  }
}
/**
 * The name of the video or audio file this tab uploaded to the draft, for "check your story"
 * (Joel, 2026-11-14); null if this tab didn't finish one (another tab or device, or a reload in
 * a new tab: the name is never stored at the server).
 */
export function mediaName(owner: string, draftId: string): string | null {
  const k = readKept(owner, draftId);
  return k?.done ? k.name : null;
}
function writeKept(owner: string, draftId: string, kept: Kept | null) {
  const key = keptKey(owner, draftId);
  if (kept) setShareItem(holdOf(owner), key, JSON.stringify(kept));
  else removeShareItem(key);
}

type Ready = { draftId: string; version: number };

/**
 * The upload's link and what this tab keeps of it. `linkFor` answers the link and the draft it's
 * for, or null when the run was left behind, the page asks to reload, or `prepare` gave a reason
 * (`setProblem`); a refusal is thrown.
 */
export function useUploadLink({
  calls,
  owner,
  format,
  prepare,
  whenStale,
  changedElsewhere,
  setVersion,
  setProblem,
  onCounted,
  onReplaced,
}: {
  calls: ShareApi;
  owner: string;
  format: UploadFormat;
  prepare: () => Promise<Ready | string>;
  whenStale: () => Promise<StaleOutcome>;
  changedElsewhere: () => void;
  setVersion: (version: number) => void;
  setProblem: (problem: string) => void;
  onCounted: () => void;
  onReplaced?: () => void;
}) {
  const [kept, setKept] = useState<Kept | null>(null);

  const remember = useCallback(
    (id: string, k: Kept | null) => {
      writeKept(owner, id, k);
      setKept(k);
    },
    [owner],
  );

  /** A new video for the file, once per request (upload-request.ts). */
  const newUpload = useUploadRequest({
    calls,
    owner,
    slot: 'upload-request',
    prepare,
    whenStale,
    changedElsewhere,
    setVersion,
    onProblem: setProblem,
    reuse: useCallback(
      (kept: { request: UploadRequest }, request: UploadRequest) =>
        kept.request.format === request.format,
      [],
    ),
  });

  /**
   * A fresh link for the same video. Changed elsewhere: the draft's one check (REQ-SAV-001,
   * KC-24); asked once more at the newer version only when nothing the person wrote, chose or saw
   * changed. Null when left behind or it asks nothing more.
   */
  const signResume = useCallback(
    async (
      ready: Ready,
      request: UploadRequest,
      gone: () => boolean,
    ): Promise<UploadTarget | null> => {
      const resume = (at: Ready) =>
        calls.uploadUrl(at.draftId, at.version, { ...request, resume: true });
      try {
        return await resume(ready);
      } catch (err) {
        if (!(err instanceof StaleVersion) || gone()) throw err;
      }
      if ((await whenStale()) !== 'same' || gone()) return null;
      const now = await prepare();
      if (gone()) return null;
      if (typeof now === 'string') {
        setProblem(now);
        return null;
      }
      try {
        return await resume(now);
      } catch (again) {
        if (again instanceof StaleVersion) changedElsewhere();
        throw again;
      }
    },
    [calls, changedElsewhere, prepare, setProblem, whenStale],
  );

  /**
   * The kept upload carried on with a fresh link: its target, null when left behind or asked to
   * reload, or `new` when there's nothing left to carry on (it finished, or the video was
   * replaced elsewhere). A resume writes nothing, so it needs no kept key.
   */
  const carryOn = useCallback(
    async (
      k: Kept,
      ready: Ready,
      request: UploadRequest,
      gone: () => boolean,
      /** The upload starts again at Bunny with this link, so its end is the one that counts. */
      fromStart = false,
    ): Promise<UploadTarget | null | 'new'> => {
      try {
        const target = await signResume(ready, request, gone);
        if (!target || gone()) return null;
        remember(ready.draftId, {
          ...k,
          target,
          beganEndsAt: fromStart
            ? target.expiresAt
            : (k.beganEndsAt ?? k.target.expiresAt),
        });
        return target;
      } catch (err) {
        if (gone()) return null;
        // Asked to reload: nothing more is asked for.
        if (err instanceof StaleVersion) return null;
        if (err instanceof ApiUserProblem && err.code === 'nothing_to_resume') {
          return 'new';
        }
        throw err;
      }
    },
    [remember, signResume],
  );

  /**
   * The same file's upload carried on: its kept link while that lasts, else a new one for the
   * same video, from the beginning once the link the upload began with has ended. `new` when
   * there's nothing left to carry on.
   */
  const keptLink = useCallback(
    async (
      k: Kept,
      ready: Ready,
      request: UploadRequest,
      gone: () => boolean,
    ): Promise<Link | null | 'new'> => {
      // Our server's clock, never the device's: Bunny's link ends by it.
      const now = timeByServer();
      const fromStart = Date.parse(k.beganEndsAt ?? k.target.expiresAt) <= now;
      if (!fromStart && Date.parse(k.target.expiresAt) - now > RENEW_MS) {
        return { target: k.target, draftId: ready.draftId };
      }
      const resumed = await carryOn(k, ready, request, gone, fromStart);
      if (resumed === 'new' || !resumed) return resumed;
      return {
        target: resumed,
        draftId: ready.draftId,
        ...(fromStart && { fromStart }),
      };
    },
    [carryOn],
  );

  /** A link for the file: the kept one while it lasts, else a new one for the same video. */
  const linkFor = useCallback(
    async (
      file: File,
      contentType: string,
      durationSeconds: number | undefined,
      gone: () => boolean,
    ): Promise<Link | null> => {
      const ready = await prepare();
      if (gone()) return null;
      if (typeof ready === 'string') {
        setProblem(ready);
        return null;
      }
      const request: UploadRequest = {
        format,
        contentType,
        fileSizeBytes: file.size,
        ...(durationSeconds ? { durationSeconds } : {}),
      };
      const k = readKept(owner, ready.draftId);
      if (k && !k.done && sameFile(k, file)) {
        const kept = await keptLink(k, ready, request, gone);
        if (kept !== 'new') return kept;
      }
      // A new video replaces the story's file once api-user has the request, answered or not
      // (Codex, PR 228 round 4): the finished record stops vouching for the old file before it's
      // sent, so a lost answer never leaves the old file's tick and name on "Review and submit".
      if (k?.done) remember(ready.draftId, null);
      const target = await newUpload(file, ready, request, gone);
      if (!target) return null;
      onCounted();
      onReplaced?.();
      remember(ready.draftId, {
        name: file.name,
        size: file.size,
        lastModified: file.lastModified,
        videoId: target.signed['VideoId'] ?? '',
        done: false,
        target,
        beganEndsAt: target.expiresAt,
      });
      return { target, draftId: ready.draftId };
    },
    [
      format,
      keptLink,
      newUpload,
      onCounted,
      onReplaced,
      owner,
      prepare,
      remember,
      setProblem,
    ],
  );

  return { kept, setKept, remember, linkFor };
}

/** api-user's refusal of RequestUpload, in plain words. */
export function uploadRefusal(err: unknown, noun: string): React.ReactNode {
  const restarting = restartWait(err);
  if (restarting !== undefined) {
    // The database restarting: named, with when to try again (Joel, 2026-11-09).
    return restartingProblem(err, restarting, 'Your story is saved.');
  }
  if (err instanceof StaleVersion) {
    return 'Your story was changed in another tab or window. Please choose your file again.';
  }
  if (err instanceof ApiUserProblem) {
    const p = err.problem as ApiUserProblem['problem'] & {
      availableAt?: string;
    };
    if (p.code === 'upload_limit_reached' && p.availableAt) {
      const when = new Intl.DateTimeFormat('en-GB', {
        weekday: 'long',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Europe/London',
      }).format(new Date(p.availableAt));
      return `You’ve started as many uploads as you can for now. Your story is saved: you can upload your ${noun} from ${when}.`;
    }
  }
  // On our side: only the plain message (Joel, 2026-11-09); else the refusal's own words.
  return plainProblem(
    err,
    `Your ${noun} couldn’t be uploaded. Your story is saved; please try again.`,
    'Your story is saved.',
  );
}
