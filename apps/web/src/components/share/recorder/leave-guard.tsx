'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Dialog, Text } from '@heisreal/web-ui';
import { primary, secondary } from '../step-layout';

/**
 * "Leave without your recording?" (BR6, REQ-SHR-152): while a recording is only on this device
 * (being recorded, at its review, or uploading after "Use and upload this file"), the ways off the upload step
 * (Back, the steps at the top, "Save Draft and Exit") ask first, and closing or reloading the
 * page brings the browser's own question. The one exception to REQ-SHR-053. Continue needs no
 * question: it waits, greyed out, until the recording has uploaded (BR19).
 *
 * The recorder and the upload panel each say what they hold (`hold`); the flow asks before it
 * moves (`ask`).
 */
export interface LeaveGuard {
  /** What `who` holds now: the recording's length in seconds, or null for nothing. */
  hold: (who: string, seconds: number | null) => void;
  /** Runs `leave` at once when nothing is held, else after the person chooses Leave. */
  ask: (leave: () => void) => void;
}

const nothingHeld: LeaveGuard = { hold: () => undefined, ask: (go) => go() };
const Guard = createContext<LeaveGuard>(nothingHeld);

export const useLeaveGuard = () => useContext(Guard);

/** "6-minute", "40-second": how long the recording is, in the question's words. */
function howLong(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}-second`;
  return `${Math.round(seconds / 60)}-minute`;
}

export function LeaveGuardProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const held = useRef(new Map<string, number>());
  const [holding, setHolding] = useState(false);
  /** `unloads`: leaving loads another page (a link), rather than moving within this one. */
  const [asking, setAsking] = useState<{
    leave: () => void;
    unloads?: boolean;
  } | null>(null);
  const stay = useRef<HTMLButtonElement>(null);
  /**
   * The person chose Leave by a link: the browser's own question isn't asked on top. Until the
   * page goes, anything they do here again brings the question back.
   */
  const leaving = useRef(false);

  const longest = () => Math.max(0, ...held.current.values());

  const guard = useMemo<LeaveGuard>(
    () => ({
      hold: (who, seconds) => {
        if (seconds === null) held.current.delete(who);
        else {
          held.current.set(who, seconds);
          leaving.current = false;
        }
        setHolding(held.current.size > 0);
      },
      ask: (leave) => {
        if (held.current.size === 0) leave();
        else setAsking({ leave });
      },
    }),
    [],
  );

  // Closing or reloading the tab: the browser asks in its own words.
  useEffect(() => {
    if (!holding) return;
    const ask = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // A link in the page (the header, the footer) moves without unloading it: asked here too.
    const link = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!(a instanceof HTMLAnchorElement) || a.target === '_blank') return;
      if (a.hasAttribute('download')) return;
      // A jump within this page ("Skip to content") leaves nothing.
      if (a.pathname === window.location.pathname && a.hash) return;
      e.preventDefault();
      e.stopPropagation();
      const href = a.href;
      setAsking({ leave: () => window.location.assign(href), unloads: true });
    };
    // Still here (the link didn't load a page): the question is back.
    const stayed = () => {
      leaving.current = false;
    };
    window.addEventListener('beforeunload', ask);
    document.addEventListener('click', link, true);
    document.addEventListener('pointerdown', stayed, true);
    document.addEventListener('keydown', stayed, true);
    return () => {
      window.removeEventListener('beforeunload', ask);
      document.removeEventListener('click', link, true);
      document.removeEventListener('pointerdown', stayed, true);
      document.removeEventListener('keydown', stayed, true);
    };
  }, [holding]);

  const close = useCallback(() => setAsking(null), []);
  return (
    <Guard.Provider value={guard}>
      {children}
      <Dialog
        open={!!asking}
        onClose={close}
        title="Leave without your recording?"
        closeLabel="Stay"
        initialFocus={stay}
        footer={
          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button
              type="button"
              className={secondary}
              onClick={() => {
                // Nothing is let go here: a move within the page that happens takes the recorder
                // and the upload off the page, which let go themselves; one that doesn't (the
                // step already showing, a save that fails) keeps them, and the question.
                const leave = asking?.leave;
                if (asking?.unloads) leaving.current = true;
                setAsking(null);
                leave?.();
              }}
            >
              Leave
            </button>
            <button
              ref={stay}
              type="button"
              className={primary}
              onClick={close}
            >
              Stay
            </button>
          </div>
        }
      >
        <Text>
          Your {howLong(asking ? longest() : 0)} recording hasn’t been sent. If
          you leave, it’s lost.
        </Text>
      </Dialog>
    </Guard.Provider>
  );
}
