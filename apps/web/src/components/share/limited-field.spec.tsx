import { act, fireEvent, render, screen } from '@testing-library/react';
import { Activity, useState } from 'react';
import { useLimitedField } from './limited-field';

// What no real browser has been seen to do, so no e2e test can make it: a composition that ends
// with no `compositionend`. The composition itself is tested in a browser (share.e2e.ts).

function Box({ saved }: { saved: (title: string) => void }) {
  const [title, setTitle] = useState('Old');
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
