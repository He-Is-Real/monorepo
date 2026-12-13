/**
 * Our own client for the Player.js messages Bunny's player answers (https://github.com/embedly/player.js
 * describes the protocol; its npm package is unmaintained, so we don't use it). It talks to one
 * player frame at a time through `postMessage`, in JSON strings, and loads nothing from Bunny.
 *
 * The player says `ready` when it has loaded; only then are commands sent (a command sent earlier
 * waits for it). It may have said so before this page's script ran, so the client also asks for
 * `ready` (`addEventListener`) when it attaches and each time the frame loads: a ready player
 * answers it again. On the first `ready` it asks for `timeupdate` events, which the player sends
 * about four times a second while playing. A message counts only when it comes from the attached frame's
 * window and the player's own origin (the frame's `src`); anything else is ignored.
 *
 * Nothing here logs: a player's address holds its signed token.
 */

const CONTEXT = 'player.js';
const VERSION = '0.0.11';
/** The listener ids we register: the player sends them back with each event. */
const READY_LISTENER = 'heisreal-ready';
const TIME_LISTENER = 'heisreal-time';

interface Message {
  context?: unknown;
  event?: unknown;
  value?: unknown;
}

/** The message's data as a Player.js message, or undefined (the player sends JSON strings). */
function parse(data: unknown): Message | undefined {
  let value = data;
  if (typeof data === 'string') {
    try {
      value = JSON.parse(data);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== 'object') return undefined;
  const message = value as Message;
  return message.context === CONTEXT ? message : undefined;
}

/** `https://host[:port]` of a frame's address, or undefined when it has none we can read. */
function originOf(src: string): string | undefined {
  try {
    const url = new URL(src);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

export class PlayerJsClient {
  private frame: HTMLIFrameElement | null = null;
  private origin: string | undefined;
  private ready = false;
  /** A "play from here" pressed before the attached frame's player was ready, in seconds. */
  private pending: number | undefined;

  /** `onTime`: the player's current time, in seconds, on each `timeupdate`. */
  constructor(private readonly onTime: (seconds: number) => void) {}

  /**
   * The frame to talk to, or null when there is none (unmounted, or its page hidden). A new
   * frame (PlayerFrame makes one each time its page is shown again) starts unready, and is
   * subscribed again when it says `ready`. A "play from here" still waiting for the old frame is
   * dropped: it was pressed for that frame, and the new one must never play without a press of
   * its own (REQ-BRW-030). True when the frame changed.
   */
  attach(frame: HTMLIFrameElement | null): boolean {
    if (frame === this.frame) return false;
    this.frame?.removeEventListener('load', this.askReady);
    this.frame = frame;
    this.origin = frame ? originOf(frame.src) : undefined;
    this.ready = false;
    this.pending = undefined;
    frame?.addEventListener('load', this.askReady);
    this.askReady();
    return true;
  }

  /** Asks the player to say `ready` (again, if it already has). Lost while it isn't loaded. */
  private readonly askReady = (): void => {
    this.send('addEventListener', 'ready', READY_LISTENER);
  };

  /** Plays the story from `seconds`: now if the player is ready, else once it is. */
  playFrom(seconds: number): void {
    if (!this.ready) {
      this.pending = seconds;
      return;
    }
    this.send('setCurrentTime', seconds);
    this.send('play');
  }

  /** For `window`'s `message` events. */
  readonly handleMessage = (event: MessageEvent): void => {
    const window = this.frame?.contentWindow;
    if (!window || event.source !== window || event.origin !== this.origin)
      return;
    const message = parse(event.data);
    if (!message) return;
    if (message.event === 'ready') {
      if (this.ready) return; // asked again: already subscribed
      this.ready = true;
      this.send('addEventListener', 'timeupdate', TIME_LISTENER);
      const pending = this.pending;
      this.pending = undefined;
      if (pending !== undefined) this.playFrom(pending);
    } else if (message.event === 'timeupdate') {
      const seconds = (message.value as { seconds?: unknown } | undefined)
        ?.seconds;
      if (typeof seconds === 'number' && Number.isFinite(seconds))
        this.onTime(seconds);
    }
  };

  private send(method: string, value?: unknown, listener?: string): void {
    const window = this.frame?.contentWindow;
    if (!window || !this.origin) return;
    window.postMessage(
      JSON.stringify({
        context: CONTEXT,
        version: VERSION,
        method,
        ...(value === undefined ? {} : { value }),
        ...(listener === undefined ? {} : { listener }),
      }),
      this.origin,
    );
  }
}
