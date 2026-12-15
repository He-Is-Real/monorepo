import { fireEvent, render, screen } from '@testing-library/react';
import { AddName } from './theme-category';

// A name written with an input method (other-language and some phone keyboards): the word is
// composed in the box first, where Enter chooses it.

function composing() {
  const onAdd = jest.fn();
  render(<AddName ariaLabel="Add" field="New name" onAdd={onAdd} />);
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  const box = screen.getByLabelText('New name');
  fireEvent.compositionStart(box);
  fireEvent.change(box, { target: { value: '希望' } });
  return { box, onAdd };
}

it('Enter that chooses a composed word doesn’t add the name yet; the next Enter does (REQ-ADM-021)', () => {
  const { box, onAdd } = composing();
  fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
  expect(onAdd).not.toHaveBeenCalled();
  fireEvent.compositionEnd(box);
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(onAdd).toHaveBeenCalledWith('希望');
});

it('leaving the box while a word is composed adds the name with it (REQ-ADM-021)', () => {
  const { box, onAdd } = composing();
  fireEvent.blur(box);
  expect(onAdd).toHaveBeenCalledWith('希望');
});
