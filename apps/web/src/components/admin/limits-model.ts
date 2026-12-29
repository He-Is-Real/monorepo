/**
 * /admin/limits' limits: each one's words, unit and group, how the page shows a stored value, and
 * the form's check before Save.
 */

/** The contract's `SubmissionSettingsValues`: every limit, in bytes and seconds. */
export type Field =
  | 'storyTextMin'
  | 'storyTextMax'
  | 'themesMin'
  | 'themesMax'
  | 'openDraftsMax'
  | 'submissionsPer7Days'
  | 'uploadsPer7Days'
  | 'uploadRequestsPerHour'
  | 'videoMaxBytes'
  | 'audioMaxBytes'
  | 'mediaMaxSeconds'
  | 'imageMaxBytes'
  | 'imageMaxUploadSeconds'
  | 'audioMaxUploadSeconds'
  | 'videoMaxUploadSeconds'
  | 'rejectedRetentionDays'
  | 'editingRetentionDays';
export type Values = Record<Field, number>;

/** The contract's `AdminSubmissionSettings`. */
export interface Settings {
  version: number;
  settings: Values;
  bounds: Record<Field, { min: number; max: number }>;
}

/** 1 MB as the page shows it: 1,048,576 bytes, so today's 4 GiB reads 4,096 MB. */
const MB = 1_048_576;
/** 1 KB likewise: 1,024 bytes, so a picture's 3 MiB reads 3,072 KB. */
const KB = 1024;

/** Each limit in plain words, with the unit shown and how many stored units make one. */
export const GROUPS: {
  title: string;
  /** A short note about this group's limits (next to the limits they're about). */
  note?: string;
  fields: { field: Field; label: string; unit: string; per?: number }[];
}[] = [
  {
    title: 'Written stories',
    fields: [
      {
        field: 'storyTextMin',
        label: 'Shortest story that can be sent',
        unit: 'characters',
      },
      { field: 'storyTextMax', label: 'Longest story', unit: 'characters' },
    ],
  },
  {
    title: 'Themes',
    fields: [
      {
        field: 'themesMin',
        label: 'Fewest themes a story needs',
        unit: 'themes',
      },
      { field: 'themesMax', label: 'Most themes on a story', unit: 'themes' },
    ],
  },
  {
    title: 'Rate limit',
    note: 'Trusted submitters skip the draft, weekly and upload-count limits, and get the largest file sizes and lengths.',
    fields: [
      {
        field: 'openDraftsMax',
        label: 'Unfinished drafts one person can have',
        unit: 'drafts',
      },
      {
        field: 'submissionsPer7Days',
        label: 'Stories one person can send for review',
        unit: 'per 7 days',
      },
      {
        field: 'uploadsPer7Days',
        label: 'Video or audio files one person can upload',
        unit: 'per 7 days',
      },
      {
        field: 'uploadRequestsPerHour',
        label: 'Upload attempts one person can start',
        unit: 'per hour',
      },
    ],
  },
  {
    title: 'Video and audio',
    // MA4 D (Joel, 2026-12-29): each upload time sits next to the size it is for.
    note: 'Trusted submitters get the largest file sizes and lengths. An upload time is how long someone has to send the file once it starts: a file can be replaced until 10 minutes plus that time after its upload began, so moderators wait that long before approving.',
    fields: [
      {
        field: 'videoMaxBytes',
        label: 'Largest video file',
        unit: 'MB',
        per: MB,
      },
      {
        field: 'videoMaxUploadSeconds',
        label: 'Longest video upload',
        unit: 'minutes',
        per: 60,
      },
      {
        field: 'audioMaxBytes',
        label: 'Largest audio file',
        unit: 'MB',
        per: MB,
      },
      {
        field: 'audioMaxUploadSeconds',
        label: 'Longest audio upload',
        unit: 'minutes',
        per: 60,
      },
      {
        field: 'mediaMaxSeconds',
        label: 'Longest video or audio',
        unit: 'minutes',
        per: 60,
      },
    ],
  },
  {
    // Joel, 2026-11-20: "admin modifiable limitations for image object size".
    title: 'Pictures',
    note: 'For every story’s picture or video thumbnail, trusted submitters included. The person’s device makes it a WebP at most 2,048 pixels across first: photos come to about 200–1,000 KB. The upload time must allow for the largest picture at the slowest speed the picture store accepts, 200 bytes a second.',
    fields: [
      {
        field: 'imageMaxBytes',
        label: 'Largest picture file',
        unit: 'KB',
        per: KB,
      },
      {
        field: 'imageMaxUploadSeconds',
        label: 'Longest picture upload',
        unit: 'minutes',
        per: 60,
      },
    ],
  },
  {
    // Joel, 2026-11-11: the nightly clean-up's deletion times.
    title: 'Deleting old stories',
    note: 'How long we keep a story that was sent but won’t be published: the nightly clean-up then deletes it, files included.',
    fields: [
      {
        field: 'rejectedRetentionDays',
        label: 'Keep a story we didn’t accept for',
        unit: 'days after the decision',
      },
      {
        field: 'editingRetentionDays',
        label: 'Keep a sent-back or edited story nobody touches for',
        unit: 'days',
      },
    ],
  },
];
export const ALL = GROUPS.flatMap((g) => g.fields);
/** Which group each limit is in. */
export const GROUP_OF = Object.fromEntries(
  GROUPS.flatMap((g, i) => g.fields.map((f) => [f.field, i])),
) as Record<Field, number>;
export const LABEL = Object.fromEntries(ALL.map((f) => [f.field, f])) as Record<
  Field,
  (typeof ALL)[number]
>;

export const number = (n: number) => n.toLocaleString('en-GB');
/** A stored value in the page's unit (at most 2 decimals, for a value set outside the page). */
export const shown = (field: Field, value: number) =>
  String(Math.round((value / (LABEL[field].per ?? 1)) * 100) / 100);
/** A field's bounds in the page's unit, whole numbers inside the stored bounds. */
export const range = (s: Settings, field: Field) => {
  const per = LABEL[field].per ?? 1;
  const { min, max } = s.bounds[field];
  return { min: Math.ceil(min / per), max: Math.floor(max / per) };
};

/**
 * The form's values in bytes and seconds, or the fields that are wrong. `text` is what the boxes
 * hold, `start` what they held when loaded: an unchanged box keeps the stored value exactly.
 */
export function checkLimits(
  settings: Settings,
  text: Record<Field, string>,
  start: Record<Field, string>,
): { values: Values } | { errors: Partial<Record<Field, string>> } {
  const values = {} as Values;
  const errs: Partial<Record<Field, string>> = {};
  for (const { field, unit, per = 1 } of ALL) {
    const t = text[field].trim();
    const { min, max } = range(settings, field);
    const n = Number(t);
    if (t === start[field]) {
      values[field] = settings.settings[field]; // unchanged: exactly as stored
    } else if (t === '' || !Number.isInteger(n) || n < min || n > max) {
      errs[field] =
        `Enter a whole number from ${number(min)} to ${number(max)} (${unit}).`;
    } else {
      values[field] = n * per;
    }
  }
  pairErrors(values, errs, text, start);
  return Object.keys(errs).length ? { errors: errs } : { values };
}

/** The checks between two fields, each only when both of its fields are valid on their own. */
function pairErrors(
  values: Values,
  errs: Partial<Record<Field, string>>,
  text: Record<Field, string>,
  start: Record<Field, string>,
) {
  if (
    !errs.storyTextMin &&
    !errs.storyTextMax &&
    values.storyTextMin > values.storyTextMax
  )
    errs.storyTextMin = 'The shortest story can’t be longer than the longest.';
  if (!errs.themesMin && !errs.themesMax && values.themesMin > values.themesMax)
    errs.themesMin = 'The fewest themes can’t be more than the most.';
  const picture = pictureTimeError(values, text, start);
  if (picture && !errs.imageMaxBytes && !errs.imageMaxUploadSeconds)
    errs[picture.field] = picture.message;
}

/** The slowest picture upload the picture store accepts (api-admin checks the same). */
const SLOWEST_PICTURE_BYTES_PER_SECOND = 200;

/**
 * The largest picture file must arrive within the longest picture upload at 200 bytes a second:
 * said on the box that was changed (the upload time when both were), in the page's units.
 */
function pictureTimeError(
  values: Values,
  text: Record<Field, string>,
  start: Record<Field, string>,
): { field: Field; message: string } | null {
  const bytes = values.imageMaxBytes;
  const seconds = values.imageMaxUploadSeconds;
  if (bytes === undefined || seconds === undefined) return null;
  if (bytes <= seconds * SLOWEST_PICTURE_BYTES_PER_SECOND) return null;
  const timeChanged =
    text.imageMaxUploadSeconds.trim() !== start.imageMaxUploadSeconds;
  const sizeChanged = text.imageMaxBytes.trim() !== start.imageMaxBytes;
  if (sizeChanged && !timeChanged) {
    const most = Math.floor((seconds * SLOWEST_PICTURE_BYTES_PER_SECOND) / KB);
    return {
      field: 'imageMaxBytes',
      message: `With a ${number(seconds / 60)}-minute picture upload, the largest picture file can be at most ${number(most)} KB. Make the upload time longer first.`,
    };
  }
  const least = Math.ceil(bytes / SLOWEST_PICTURE_BYTES_PER_SECOND / 60);
  return {
    field: 'imageMaxUploadSeconds',
    message: `A ${number(Math.round(bytes / KB))} KB picture needs at least ${number(least)} minutes to upload at the slowest speed we accept.`,
  };
}
