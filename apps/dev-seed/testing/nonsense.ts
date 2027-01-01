import type { PrivateFiles } from '../src/app/private/files';

/**
 * The private files' shape, filled with nonsense for the tests. Never a realistic story, prompt or
 * area, and nothing from the real files, which stay out of this public repository.
 */
export const nonsense = (): PrivateFiles => ({
  testStories: [
    {
      id: 'ts001',
      title: 'Zxq plover nine',
      body: 'Wibble frobnic quux.',
      primaryFormat: 'written',
      themes: ['hope', 'healing'],
      expected: { min: 61, max: 97 },
      expectedNote: 'Snarfle the grommet.',
      heldBack: false,
    },
    {
      id: 'ts002',
      title: 'Zxq plover ten',
      primaryFormat: 'video',
      themes: ['hope'],
      transcript: [
        { startMs: 0, text: 'Wibble frobnic.' },
        { startMs: 4200, text: 'Quux plover.' },
      ],
      expected: { min: 3, max: 23 },
      expectedNote: 'Snarfle no grommet.',
      heldBack: true,
    },
    {
      id: 'ts003',
      title: 'Zxq plover eleven',
      body: 'Quux.',
      primaryFormat: 'audio',
      themes: [],
      transcript: [{ startMs: 0, text: 'Frobnic.' }],
      expected: { min: 37, max: 37 },
      expectedNote: 'Snarfle.',
      heldBack: false,
    },
  ],
  aiConfig: {
    systemPrompt: 'Wibble the plover.',
    areas: [
      { key: 'one', title: 'Area one', guidance: 'Frobnic the quux.' },
      { key: 'two', title: 'Area two', guidance: 'Grommet the quux.' },
    ],
    model: 'model-1.0.0',
    principles: 0,
  },
});

/** The two files' text, as the private folder and the bucket hold them. */
export const nonsenseFiles = (
  { testStories, aiConfig } = nonsense(),
): Record<string, string> => ({
  'test-stories.json': JSON.stringify({ stories: testStories }),
  'ai-config.json': JSON.stringify(aiConfig),
});

/** Words and range ends of the set that no log line, error or printed line may hold. */
export const NONSENSE_WORDS =
  /zxq|plover|wibble|frobnic|quux|snarfle|grommet|area one|\b(61|97|23|37)\b/i;
