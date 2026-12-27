import { renderHook } from '@testing-library/react';
import { useLastRead } from './draft-last-read';

// Codex review of #583, round 2: the share page opening on a draft while its last save is under
// way reads it twice, and the first read said nothing about the second.

/** A read whose answer is let through by the test. */
function held() {
  let answer!: (value: boolean | null) => void;
  const waits = new Promise<boolean | null>((r) => (answer = r));
  return { read: () => waits, answer };
}

function reads() {
  const intent = { current: 0 };
  const { result } = renderHook(() => useLastRead(intent));
  return { intent, asked: result.current };
}

describe('A read of a draft overtaken by another', () => {
  it.each([true, false])(
    'answers what a later read of the same draft does (%s), once it has (REQ-SHR-171)',
    async (editable) => {
      const { asked } = reads();
      const [one, two] = [held(), held()];
      const first = asked('a', one.read);
      const second = asked('a', two.read);
      let heard: unknown = 'nothing';
      void first.then((got) => (heard = got));
      one.answer(null);
      await new Promise((r) => setTimeout(r, 0));
      expect(heard).toBe('nothing');
      two.answer(editable);
      expect(await first).toBe(editable);
      expect(await second).toBe(editable);
    },
  );

  it('fails as the later read of the same draft does', async () => {
    const { asked } = reads();
    const first = asked('a', async () => null);
    const second = asked('a', () => Promise.reject(new Error('gone')));
    await expect(first).rejects.toThrow('gone');
    await expect(second).rejects.toThrow('gone');
  });

  it('answers null when another draft was asked for, or a new story after them', async () => {
    const { asked, intent } = reads();
    const other = asked('a', async () => null);
    void asked('b', async () => true);
    expect(await other).toBeNull();

    const before = asked('a', async () => null);
    void asked('a', async () => true);
    intent.current++;
    expect(await before).toBeNull();
  });

  it('answers its own null when nothing came after it', async () => {
    expect(await reads().asked('a', async () => null)).toBeNull();
  });
});
