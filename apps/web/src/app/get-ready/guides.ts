import { writeLog } from '@heisreal/logging';
import { listThemes, type ThemeRef } from '@/lib/browse';
import { LegalUnavailableError, readLegalDocument } from '@/lib/legal';
import { StoriesUnavailableError } from '@/lib/public-stories';

/** What Get ready shows from api-public-read. */
export interface Guides {
  /** The latest preparation guidelines and questions to guide you, as Markdown. */
  guidelines: string;
  questions: string;
  /** The starter topics: the themes an Admin has highlighted. */
  topics: ThemeRef[];
}

/** The guides, or that one of them can't be read (with a restart's estimate when that's why). */
export async function readGuides(): Promise<
  Guides | { unavailable: true; restartingSeconds?: number }
> {
  const [guidelines, questions, themes] = await Promise.all([
    readLegalDocument('preparation-guidelines'),
    readLegalDocument('guiding-questions'),
    listThemes().catch((err: unknown) => {
      if (!(err instanceof StoriesUnavailableError)) throw err;
      writeLog('ERROR', err.message);
      return err;
    }),
  ]);
  if (
    guidelines instanceof LegalUnavailableError ||
    questions instanceof LegalUnavailableError ||
    themes instanceof StoriesUnavailableError
  ) {
    const restartingSeconds = [guidelines, questions, themes]
      .map((r) => ('restartingSeconds' in r ? r.restartingSeconds : undefined))
      .find((s) => s !== undefined);
    return { unavailable: true, restartingSeconds };
  }
  return {
    guidelines: guidelines.latest.content,
    questions: questions.latest.content,
    topics: themes.flatMap((c) => c.themes.filter((t) => t.highlighted)),
  };
}
