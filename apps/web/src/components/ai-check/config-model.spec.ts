import {
  changesBetween,
  checkForm,
  type Form,
  moved,
  storyIn,
} from './config-model';

const area = (id: string, title = id, guidance = '') => ({
  id,
  key: id,
  title,
  guidance,
});
const form = (patch: Partial<Form> = {}): Form => ({
  systemPrompt: 'Seven paper boats.',
  areas: [area('one'), area('two'), area('three')],
  principlesVersion: 1,
  ...patch,
});
const texts = (after: Form) => changesBetween(form(), after).map((c) => c.text);

describe('changesBetween', () => {
  it('lists nothing when nothing differs', () => {
    expect(texts(form())).toEqual([]);
  });

  it('names each change by its area and number', () => {
    expect(
      texts(
        form({
          principlesVersion: 2,
          systemPrompt: 'Eight.',
          areas: [
            area('one', 'First', 'Blue lamps.'),
            area('three'),
            { id: 'new-1', title: 'Four', guidance: '' },
          ],
        }),
      ),
    ).toEqual([
      'Sharing Principles: version 1 → version 2',
      'System prompt: changed',
      'Area 1 “First”: renamed from “one”, guidance changed',
      'Area 3 “Four”: added',
      'Area “two”: removed',
    ]);
  });

  it('says the areas are in a new order only when those kept are', () => {
    expect(texts(form({ areas: moved(form().areas, 0, 2) }))).toEqual([
      'Areas: in a new order',
    ]);
  });
});

describe('the save bar’s list', () => {
  it('has a field of its own for each line, whatever the areas are called', () => {
    const named = ['principles', 'prompt', 'order', 'removed-two', 'two'];
    const before = form({ areas: named.map((id) => area(id)) });
    const after = form({
      principlesVersion: 2,
      systemPrompt: 'Eight.',
      areas: ['order', 'removed-two', 'principles', 'prompt'].map((id) =>
        area(id, id, 'Blue lamps.'),
      ),
    });
    const fields = changesBetween(before, after).map((c) => c.field);
    expect(fields).toHaveLength(8);
    expect(new Set(fields).size).toBe(8);
  });
});

describe('checkForm', () => {
  it('takes a form api-admin would take', () => {
    expect(checkForm(form())).toBeNull();
  });

  it('refuses an empty prompt, no area, and a title used twice whatever its capitals', () => {
    expect(checkForm(form({ systemPrompt: ' ', areas: [] }))).toMatchObject({
      prompt: expect.any(String),
      areas: expect.any(String),
    });
    expect(
      Object.keys(
        checkForm(form({ areas: [area('one', 'Same'), area('two', 'SAME ')] }))
          ?.titles ?? {},
      ),
    ).toEqual(['two']);
  });
});

describe('storyIn', () => {
  it.each([
    ['https://example.com/moderation/mod_written?x=1', 'mod_written', true],
    [
      '/moderation/01KDW0000000000000000000AB',
      '01KDW0000000000000000000AB',
      true,
    ],
    ['01KDW0000000000000000000AB', '01KDW0000000000000000000AB', true],
    ['mod_written', 'mod_written', false],
    ['habit', 'habit', false],
  ])('%s', (text, id, sure) => {
    expect(storyIn(text)).toEqual({ id, sure });
  });

  it('takes words with a space as a title', () => {
    expect(storyIn('a habit')).toBeNull();
  });
});
