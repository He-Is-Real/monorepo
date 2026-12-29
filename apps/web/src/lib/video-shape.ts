import type { Movie } from 'mp4box';

/**
 * What the browser can tell about a chosen video or audio file before it uploads (thumbnail crop,
 * Joel 2026-11-21): its length, and for a video its shape (width and height as it's shown,
 * a phone's "turn this" note applied) and whether this browser can play it.
 *
 * The browser's own quick look comes first. What it can't tell is read from an MP4, MOV or M4A
 * file's header with mp4box.js (its `moov` box, wherever it is in the file), which phones record.
 * A file that isn't all there is found too. Nothing is uploaded for any of it, and all of it has one
 * time limit (`lookAtFile`), as a file still in the cloud can be read slowly or never.
 */
export interface MediaFacts {
  /** Whole seconds, when the browser or the file's header says. */
  seconds?: number;
  /** The shape as shown, when known. */
  width?: number;
  height?: number;
  /** Whether this browser can play the video (the "moment from your video" tab). */
  playable: boolean;
}

/** The browser's quick look (a few seconds at most). */
function look(file: File, kind: 'video' | 'audio'): Promise<MediaFacts> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    const url = URL.createObjectURL(file);
    let settled = false;
    const done = (facts: MediaFacts) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      el.removeAttribute('src');
      resolve(facts);
    };
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      const seconds =
        Number.isFinite(el.duration) && el.duration > 0
          ? Math.ceil(el.duration)
          : undefined;
      const v = el as HTMLVideoElement;
      // A file whose sound plays but whose picture doesn't reads as 0 × 0: not playable here.
      const shown = kind === 'video' && v.videoWidth > 0 && v.videoHeight > 0;
      done({
        seconds,
        ...(shown ? { width: v.videoWidth, height: v.videoHeight } : {}),
        playable: shown,
      });
    };
    el.onerror = () => done({ playable: false });
    setTimeout(() => done({ playable: false }), 5000);
    el.src = url;
  });
}

/** The top-level boxes an MP4, MOV or M4A file is made of; any other type may be stray bytes. */
const KNOWN_BOXES = new Set(
  'ftyp moov mdat moof free skip wide uuid udta meta styp sidx mfra pdin'.split(
    ' ',
  ),
);

interface TopBoxes {
  /** Where the first box of each type is. */
  found: Map<string, { at: number; size: number }>;
  /**
   * How the walk ended: at the file's `end`; at a known box that claims to run past it (`cut`);
   * or anywhere else (`unsure`: stopped early, too many boxes, or bytes that aren't a known box).
   */
  ended: 'end' | 'cut' | 'unsure';
}

/** One box's type and size, from its first bytes. */
async function boxAt(
  file: File,
  at: number,
): Promise<{ type: string; size: number }> {
  const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
  const type = String.fromCharCode(
    head.getUint8(4),
    head.getUint8(5),
    head.getUint8(6),
    head.getUint8(7),
  );
  const size = head.getUint32(0);
  if (size === 0) return { type, size: file.size - at };
  if (size !== 1) return { type, size };
  // A long box's size is in the next 8 bytes; without them the file ends inside its header.
  return {
    type,
    size: head.byteLength >= 16 ? Number(head.getBigUint64(8)) : 16,
  };
}

/** The ISO boxes at the file's top level (no media read), up to the first that `enough` accepts. */
async function topBoxes(
  file: File,
  enough: (found: TopBoxes['found']) => boolean = () => false,
): Promise<TopBoxes> {
  const found: TopBoxes['found'] = new Map();
  let at = 0;
  // A phone's file has a handful of top-level boxes; this stops at anything odd.
  for (let i = 0; i < 64; i++) {
    if (at + 8 > file.size) return { found, ended: 'end' };
    const { type, size } = await boxAt(file, at);
    if (size < 8) break;
    if (!found.has(type)) found.set(type, { at, size });
    if (enough(found)) break;
    if (!KNOWN_BOXES.has(type)) break;
    at += size;
    if (at > file.size) return { found, ended: 'cut' };
  }
  return { found, ended: 'unsure' };
}

/** Whether the browser can't read the file's first or last bytes. */
async function unreadable(file: File): Promise<boolean> {
  try {
    await file.slice(0, 16).arrayBuffer();
    await file.slice(-16).arrayBuffer();
    return false;
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name;
    return name === 'NotReadableError' || name === 'NotFoundError';
  }
}

/** Whether an MP4, MOV or M4A file ends too soon: cut short, or with no `moov` (its index). */
async function endsTooSoon(file: File): Promise<boolean> {
  try {
    const { found, ended } = await topBoxes(file);
    if (!found.has('ftyp')) return false;
    return ended === 'cut' || (ended === 'end' && !found.has('moov'));
  } catch {
    return false;
  }
}

/**
 * Whether the file surely isn't all there: empty, unreadable (one still in the cloud), or an MP4,
 * MOV or M4A that ends too soon. Any doubt answers false: Bunny judges it then.
 */
async function looksIncomplete(file: File): Promise<boolean> {
  return file.size === 0 || (await unreadable(file)) || endsTooSoon(file);
}

/** The largest header we read: a phone video's `moov` is well under this. */
const MAX_MOOV_BYTES = 32 * 1024 * 1024;

/** What a file's header says; each part undefined when it doesn't. */
type HeaderFacts = Pick<MediaFacts, 'seconds' | 'width' | 'height'>;

/** The header's length in whole seconds; all ones in its length field mean "not known". */
function headerSeconds(info: Movie): number | undefined {
  // A fragmented file (a recording) says its length apart, if at all: its movie length is only
  // what comes before the fragments.
  const { num, den } = info.isFragmented
    ? (info.fragment_duration ?? { num: 0, den: 1 })
    : { num: info.duration, den: info.timescale };
  const known = num > 0 && den > 0 && num < 0xffffffff;
  return known ? Math.ceil(num / den) : undefined;
}

/**
 * The shape as shown: the first video track's size, turned by its rotation matrix (90° or 270°
 * swap the sides).
 */
function shapeOf(info: Movie): Pick<HeaderFacts, 'width' | 'height'> {
  const track = info.videoTracks[0];
  if (!track || !(track.track_width > 0) || !(track.track_height > 0))
    return {};
  const [a, b] = Array.from(track.matrix ?? []);
  // Turned a quarter: the matrix's first entry is 0 and its second isn't.
  const turned = a === 0 && b !== 0;
  return {
    width: Math.round(turned ? track.track_height : track.track_width),
    height: Math.round(turned ? track.track_width : track.track_height),
  };
}

/** An MP4, MOV or M4A file's shape and length, from its header. Undefined when it can't be read. */
async function headerFacts(file: File): Promise<HeaderFacts | undefined> {
  try {
    const { found } = await topBoxes(
      file,
      (boxes) => boxes.has('ftyp') && boxes.has('moov'),
    );
    const ftyp = found.get('ftyp');
    const moov = found.get('moov');
    if (!ftyp || !moov || moov.size > MAX_MOOV_BYTES) return undefined;
    // mp4box reads the two boxes as if they were the whole file: the facts need nothing else.
    const bytes = new Uint8Array(ftyp.size + moov.size);
    bytes.set(
      new Uint8Array(
        await file.slice(ftyp.at, ftyp.at + ftyp.size).arrayBuffer(),
      ),
      0,
    );
    bytes.set(
      new Uint8Array(
        await file.slice(moov.at, moov.at + moov.size).arrayBuffer(),
      ),
      ftyp.size,
    );
    const { createFile, MP4BoxBuffer } = await import('mp4box');
    return await new Promise((resolve) => {
      const mp4 = createFile();
      mp4.onError = () => resolve(undefined);
      mp4.onReady = (info) =>
        resolve({ ...shapeOf(info), seconds: headerSeconds(info) });
      mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes.buffer, 0));
      mp4.flush();
      // Nothing came of it: not a file mp4box can read.
      resolve(undefined);
    });
  } catch {
    return undefined;
  }
}

/**
 * The file's facts: the browser's look, then the file's header for what it couldn't tell. `found` is
 * told each time more is known.
 */
async function readMediaFacts(
  file: File,
  kind: 'video' | 'audio',
  found: (facts: MediaFacts) => void,
): Promise<void> {
  const seen = await look(file, kind);
  found(seen);
  const shapeKnown = kind === 'audio' || seen.width !== undefined;
  if (shapeKnown && seen.seconds) return;
  const header = await headerFacts(file);
  if (!header) return;
  found({
    ...seen,
    ...(shapeKnown ? {} : { width: header.width, height: header.height }),
    seconds: seen.seconds ?? header.seconds,
  });
}

/** `work`'s answer, or undefined when it hasn't come after `ms`. */
export async function inTime<T>(
  work: Promise<T>,
  ms: number,
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** How long the page looks at a chosen file, in all, before it goes on with what it knows. */
const LOOK_AT_FILE_MS = 10_000;

/**
 * Everything the page wants to know of a chosen file before it asks for an upload: whether it surely
 * isn't all there, and its facts. What isn't known within {@link LOOK_AT_FILE_MS} stays unknown.
 */
export async function lookAtFile(
  file: File,
  kind: 'video' | 'audio',
): Promise<{ incomplete: boolean; facts: MediaFacts }> {
  const known = { incomplete: false, facts: { playable: false } as MediaFacts };
  const all = async () => {
    // An incomplete file is refused, so its facts aren't waited for.
    known.incomplete = await looksIncomplete(file);
    if (!known.incomplete) await facts;
  };
  const facts = readMediaFacts(file, kind, (f) => (known.facts = f));
  await inTime(all(), LOOK_AT_FILE_MS);
  return { ...known };
}
