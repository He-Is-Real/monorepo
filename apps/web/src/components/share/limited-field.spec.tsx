import { act, fireEvent, render, screen } from '@testing-library/react';
import { Activity, useState } from 'react';
import { useLimitedField } from './limited-field';

// The orders of events that Chromium doesn't give an e2e test: a composition that ends with no
// `compositionend`, and one that outlives the text it was begun on, with each browser's order of
// `input` and `compositionend`. The composition itself is tested in a browser (share.e2e.ts).

let reload: (title: string) => void;
function Box({ saved }: { saved: (title: string) => void }) {
  const [title, setTitle] = useState('Old');
  reload = setTitle;
  const field = useLimitedField(title, 140, (t) => {
    saved(t);
    setTitle(t);
  });
  return <input aria-label="Title" {...field} />;
}
const box = () => screen.getByLabelText<HTMLInputElement>('Title');
const compose = (value: string) => {
  fireEvent.compositionStart(box());
  fireEvent.input(box(), { target: { value }, isComposing: true });
};

it('keeps a word whose composition ended by leaving the box only, and saves what is typed later', () => {
  const saved = jest.fn();
  render(<Box saved={saved} />);
  compose('Oldni');
  expect(saved).not.toHaveBeenCalled();
  fireEvent.blur(box());
  expect(saved).toHaveBeenLastCalledWith('Oldni');
  fireEvent.input(box(), { target: { value: 'Oldni!' } });
  expect(saved).toHaveBeenLastCalledWith('Oldni!');
  expect(box().value).toBe('Oldni!');
});

it('saves what is typed after its page was hidden in the middle of a composition and shown again', async () => {
  const saved = jest.fn();
  const page = (mode: 'visible' | 'hidden') => (
    <Activity mode={mode}>
      <Box saved={saved} />
    </Activity>
  );
  const { rerender } = render(page('visible'));
  compose('Oldni');
  await act(async () => rerender(page('hidden')));
  await act(async () => rerender(page('visible')));
  fireEvent.input(box(), { target: { value: 'Old!' } });
  expect(saved).toHaveBeenLastCalledWith('Old!');
  expect(box().value).toBe('Old!');
});

it('ignores a composition that goes on after Reload replaced the text, until it ends, then saves what is typed', () => {
  const saved = jest.fn();
  render(<Box saved={saved} />);
  compose('Oldni');
  act(() => reload('Theirs'));
  expect(box().value).toBe('Theirs');
  for (const value of ['Oldnih', 'Oldniha']) {
    fireEvent.input(box(), { target: { value }, isComposing: true });
    expect(box().value).toBe('Theirs');
  }
  // Chosen: some browsers have changed the box by now, and Firefox sends `input` after the end.
  box().value = 'Old你';
  fireEvent.compositionEnd(box());
  expect(box().value).toBe('Theirs');
  fireEvent.input(box(), { isComposing: false });
  expect(saved).not.toHaveBeenCalled();
  fireEvent.input(box(), { target: { value: 'Theirs!' } });
  expect(saved.mock.calls).toEqual([['Theirs!']]);
});

it('saves what is typed after Reload replaced the text, though the composition never said it ended', () => {
  const saved = jest.fn();
  render(<Box saved={saved} />);
  compose('Oldni');
  act(() => reload('Theirs'));
  fireEvent.input(box(), { target: { value: 'Theirs!' }, isComposing: false });
  expect(saved.mock.calls).toEqual([['Theirs!']]);
  expect(box().value).toBe('Theirs!');
});
