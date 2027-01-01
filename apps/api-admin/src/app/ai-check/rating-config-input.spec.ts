import type { ProblemException } from '@heisreal/http';
import { parseConfig, parsePage } from './rating-config-input';

const body = {
  version: 1,
  systemPrompt: 'Wibble',
  areas: [{ title: 'Area one', guidance: 'Frobnicate' }],
  principlesVersion: 0,
};
/** Where the refusal points, or nothing when it was taken. */
const refusedAt = (work: () => unknown) => {
  try {
    work();
    return undefined;
  } catch (err) {
    return (
      (err as ProblemException).getResponse() as {
        errors: { pointer: string }[];
      }
    ).errors[0].pointer;
  }
};
const area = (title: string, more = {}) => ({ title, guidance: '', ...more });

describe('a configuration an Admin sends', () => {
  it('is taken with one kind of line ending and no spaces round a title, so the same words compare equal', () => {
    expect(
      parseConfig({
        ...body,
        version: null,
        systemPrompt: 'One\r\nTwo',
        areas: [{ key: 'one', title: ' Area one ', guidance: 'A\rB' }],
      }),
    ).toEqual({
      version: null,
      input: {
        systemPrompt: 'One\nTwo',
        areas: [{ key: 'one', title: 'Area one', guidance: 'A\nB' }],
        principlesVersion: 0,
      },
    });
  });

  it.each<[string, string, object]>([
    ['an empty prompt', '/systemPrompt', { systemPrompt: '  ' }],
    ['no area', '/areas', { areas: [] }],
    [
      'more than 20 areas',
      '/areas',
      { areas: Array.from({ length: 21 }, (_, i) => area(`Area ${i}`)) },
    ],
    ['an area with no title', '/areas/0/title', { areas: [area(' ')] }],
    [
      'a repeated title, ignoring capitals',
      '/areas/1/title',
      { areas: [area('Area one'), area('area ONE')] },
    ],
    [
      'a repeated key',
      '/areas/1/key',
      { areas: [area('A', { key: 'k' }), area('B', { key: 'k' })] },
    ],
    ['a model', '', { model: 'another' }],
    ['version 0', '/version', { version: 0 }],
  ])('is refused with %s', (_, pointer, over) => {
    expect(refusedAt(() => parseConfig({ ...body, ...over }))).toBe(pointer);
  });
});

it('the versions list takes 1 to 50 rows and only its own cursor', () => {
  expect(parsePage(undefined, undefined)).toEqual({
    take: 20,
    before: undefined,
  });
  expect(parsePage('50', '7')).toEqual({ take: 50, before: 7 });
  expect(refusedAt(() => parsePage('51', undefined))).toBe('/limit');
  expect(refusedAt(() => parsePage(undefined, 'x'))).toBe('/cursor');
});
