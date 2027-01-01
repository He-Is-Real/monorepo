import type { Storage } from '@google-cloud/storage';
import { RefusedError } from '../config';
import { DATASET } from '../dataset';
import { aiConfigProblems, testStoriesProblems } from './rules';

/**
 * The two private files every reset loads (README.md, "The private files"): the AI check's test
 * stories and its first configuration. They never enter this public repository, and no error here
 * quotes them: these messages are logged.
 */
export const PRIVATE_FILES = {
  testStories: 'test-stories.json',
  aiConfig: 'ai-config.json',
} as const;

/** ratingTestStory:<id>, and the rating we expect of it. */
export interface TestStory {
  /** `ts` and a number of at least three digits: ts001. */
  id: string;
  title: string;
  /** A written story has one. */
  body?: string;
  primaryFormat: 'written' | 'video' | 'audio';
  /** Theme keys of the dataset (dataset/themes.ts). */
  themes: string[];
  /** A video or audio story has one: it has no recording to transcribe. */
  transcript?: { startMs: number; text: string }[];
  expected: { min: number; max: number };
  expectedNote: string;
  heldBack: boolean;
}

/** What the AI is told: loaded as ratingConfig version 1. */
export interface AiConfig {
  systemPrompt: string;
  areas: { key: string; title: string; guidance: string }[];
  model: string;
  /** The version of the Sharing Principles it is written against. */
  principles: number;
}

export interface PrivateFiles {
  testStories: TestStory[];
  aiConfig: AiConfig;
}

/** Both files from their text, by file name. Refuses, naming every problem in both. */
export function parsePrivateFiles(text: {
  testStories: string;
  aiConfig: string;
}): PrivateFiles {
  const themes = new Set(DATASET.themes.map((t) => t.key));
  const stories = parse(text.testStories, PRIVATE_FILES.testStories, (v) =>
    testStoriesProblems(v, themes),
  );
  const config = parse(text.aiConfig, PRIVATE_FILES.aiConfig, aiConfigProblems);
  const problems = [...stories.problems, ...config.problems];
  if (problems.length > 0)
    throw new RefusedError(
      `The private files have problems:\n  ${problems.join('\n  ')}`,
    );
  return {
    testStories: (stories.value as { stories: TestStory[] }).stories,
    aiConfig: config.value as AiConfig,
  };
}

/** A configuration alone, checked as the reset will. */
export function checkAiConfig(config: unknown): AiConfig {
  const problems = aiConfigProblems(config);
  if (problems.length > 0)
    throw new RefusedError(
      `The configuration has problems:\n  ${problems.join('\n  ')}`,
    );
  return config as AiConfig;
}

function parse(
  json: string,
  name: string,
  check: (value: unknown) => string[],
): { value?: unknown; problems: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    // JSON.parse's own message holds a piece of the text.
    return { problems: [`${name}: isn't valid JSON`] };
  }
  return { value, problems: check(value).map((p) => `${name}: ${p}`) };
}

/**
 * What is safe to print of a Cloud Storage error: its code (`404`, `ECONNRESET`), when it looks like one.
 * The SDK's message may quote the request, which holds a file's text.
 */
export function storageErrorCode(err: unknown): string {
  const code = String((err as { code?: unknown } | null)?.code);
  return /^(\d{3}|[A-Z][A-Z_]{1,40})$/.test(code) ? code : 'no error code';
}

/** Reads and checks both files in the bucket. Refuses when one is missing or has a problem. */
export async function loadPrivateFiles(
  bucket: string,
  storage: Pick<Storage, 'bucket'>,
): Promise<PrivateFiles> {
  const read = async (name: string) => {
    try {
      const [bytes] = await storage.bucket(bucket).file(name).download();
      return bytes.toString('utf8');
    } catch (err) {
      throw new RefusedError(
        `couldn't read gs://${bucket}/${name} (${storageErrorCode(err)})`,
      );
    }
  };
  const [testStories, aiConfig] = await Promise.all([
    read(PRIVATE_FILES.testStories),
    read(PRIVATE_FILES.aiConfig),
  ]);
  return parsePrivateFiles({ testStories, aiConfig });
}
