import React, { useEffect, useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApiUserUnavailable, StaleVersion } from '@/lib/api-user';
import { DraftConflict } from './draft-conflict';
import type { MyStory, ShareApi } from './share-api';
import { unchangedSince, useDraft } from './use-draft';

// REQ-SAV-001 (D70; Joel 2026-11-29): a save of the person's own draft refused with 412 is
// never merged or overwritten. Autosave stops, the text stays on screen, and Reload puts the
// server's latest version on the page. Two real tabs are in share.e2e.ts; this covers the hook
// and the message with api-user's answers chosen exactly.

const story = (version: number, body: string, status = 'editing'): MyStory => ({
  id: 'story_1',
  version,
  status,
  title: 'A title',
  description: '',
  body,
  bylineName: null,
  primaryFormat: 'written',
  media: [],
  image: null,
  themes: [],
  submittedAt: null,
  updatedAt: '2026-11-29T00:00:00Z',
});

const stale = () =>
  new StaleVersion({ type: 'about:blank', title: 'Stale', status: 412 });

function fakeApi(
  reads: (MyStory | Error)[],
  hold = false,
  /**
   * Each save's answer in turn: refused (412), saved at that version, or that error (no
   * answer). Default: refused.
   */
  answers: ('stale' | number | Error)[] = [],
) {
  const edits: { version: number; patch: Record<string, unknown> }[] = [];
  /** With `hold`, each save waits until `release()` before it's refused. */
  const waiting: (() => void)[] = [];
  const release = () => waiting.splice(0).forEach((go) => go());
  const api = {
    story: jest.fn(async () => {
      const next = reads.length > 1 ? reads.shift() : reads[0];
      if (next instanceof Error) throw next;
      return next as MyStory;
    }),
    edit: jest.fn(
      async (_id: string, version: number, patch: Record<string, unknown>) => {
        edits.push({ version, patch });
        if (hold) await new Promise<void>((go) => waiting.push(go));
        const answer = answers.shift() ?? 'stale';
        if (answer === 'stale') throw stale();
        if (answer instanceof Error) throw answer;
        return { id: 'story_1', version: answer };
      },
    ),
    create: jest.fn(),
  } as unknown as ShareApi;
  return { api, edits, release };
}

function Harness({ api }: { api: ShareApi }) {
  const draft = useDraft(api, 'person_1');
  const { load } = draft;
  // Once, as the flow does on "Continue".
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void load('story_1');
  }, [load]);
  return (
    <>
      <textarea
        aria-label="Your story"
        value={draft.fields.body}
        onChange={(e) => draft.update({ body: e.target.value })}
      />
      <button type="button" onClick={() => void draft.flush()}>
        Save now
      </button>
      <p data-testid="status">{draft.status}</p>
      {draft.status === 'conflict' && <DraftConflict draft={draft} />}
    </>
  );
}

async function refusedSave(api: ShareApi) {
  render(<Harness api={api} />);
  expect(await screen.findByDisplayValue('First.')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Your story'), {
    target: { value: 'Mine.' },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
  });
}

beforeEach(() => window.sessionStorage.clear());

describe('A draft changed in another tab', () => {
  it('stops autosaving and asks to reload, keeping the text on screen', async () => {
    const { api, edits } = fakeApi([story(1, 'First.'), story(2, 'Theirs.')]);
    await refusedSave(api);

    expect(screen.getByRole('alert').textContent).toContain(
      'This story was changed in another tab or window. Reload to see the latest version.',
    );
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    // No other choice: nothing is merged or overwritten.
    expect(screen.getAllByRole('button')).toHaveLength(2);
    expect(screen.getByTestId('status').textContent).toBe('conflict');
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'value',
      'Mine.',
    );
    // One save, refused; no retry at the newer version.
    expect(edits).toEqual([{ version: 1, patch: { body: 'Mine.' } }]);

    // Saving again while asked sends nothing.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    });
    expect(edits).toHaveLength(1);
  });

  it('Reload puts the latest version on the page and keeps this page’s unsaved words apart, never in the draft (REQ-SAV-001, REQ-SAV-006)', async () => {
    const { api, edits } = fakeApi([story(1, 'First.'), story(2, 'Theirs.')]);
    await refusedSave(api);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'value',
      'Theirs.',
    );
    expect(screen.getByTestId('status').textContent).toBe('saved');
    expect(screen.queryByRole('alert')).toBeNull();
    // Nothing was sent over the other tab's version.
    expect(edits).toHaveLength(1);
    // The draft's own copy is gone; only "Your unsaved changes" keeps this tab's words.
    expect(
      Object.keys(window.sessionStorage).filter(
        // What the tab knows of the draft (its version; no words) aside.
        (k) => k.includes('story_1') && !k.includes(':known:'),
      ),
    ).toEqual(['heisreal:share:person_1:kept:story_1']);
    expect(
      JSON.parse(
        window.sessionStorage.getItem('heisreal:share:person_1:kept:story_1') ??
          '',
      ),
    ).toEqual([{ field: 'body', text: 'Mine.' }]);
  });

  it('when the latest version can’t be read, the text stays and Reload can be pressed again', async () => {
    const { api } = fakeApi([
      story(1, 'First.'),
      story(2, 'Theirs.'), // read after the 412: still being edited
      new ApiUserUnavailable('offline'),
      story(2, 'Theirs.'),
    ]);
    await refusedSave(api);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'Reload to see the latest version.',
    );
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'value',
      'Mine.',
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'value',
      'Theirs.',
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a save queued while one is running stops at the refusal: one PATCH, and typing afterwards sends nothing', async () => {
    jest.useFakeTimers();
    try {
      const { api, edits, release } = fakeApi(
        [story(1, 'First.'), story(2, 'Theirs.')],
        true,
      );
      render(<Harness api={api} />);
      expect(await screen.findByDisplayValue('First.')).toBeTruthy();
      const box = screen.getByLabelText('Your story');
      const save = () =>
        fireEvent.click(screen.getByRole('button', { name: 'Save now' }));

      // One save on its way, and another asked for meanwhile (it would run next).
      fireEvent.change(box, { target: { value: 'Mine.' } });
      await act(async () => save());
      fireEvent.change(box, { target: { value: 'Mine, and more.' } });
      await act(async () => save());
      expect(edits).toHaveLength(1);

      // The first is refused: the queued one never goes.
      await act(async () => release());
      expect(screen.getByRole('alert').textContent).toContain(
        'Reload to see the latest version.',
      );
      expect(edits).toHaveLength(1);

      // Typing while asked keeps the text and schedules no save.
      fireEvent.change(box, { target: { value: 'Mine, and even more.' } });
      await act(async () => {
        jest.advanceTimersByTime(5000);
      });
      expect(edits).toHaveLength(1);
      expect(box).toHaveProperty('value', 'Mine, and even more.');
      expect(screen.getByTestId('status').textContent).toBe('conflict');
    } finally {
      jest.useRealTimers();
    }
  });

  it('stays asked to reload when the read after the refusal fails: Save sends nothing more, and Reload reads it again', async () => {
    const { api, edits } = fakeApi([
      story(1, 'First.'),
      new ApiUserUnavailable('offline'), // the read after the 412
      story(2, 'Theirs.'),
    ]);
    await refusedSave(api);

    expect(screen.getByTestId('status').textContent).toBe('conflict');
    expect(screen.getByRole('alert').textContent).toContain(
      'Reload to see the latest version.',
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    });
    expect(edits).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    });
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'value',
      'Theirs.',
    );
    expect(edits).toHaveLength(1);
  });
});

// KC-24 (Joel 2026-11-29): after a 412 the story is read once; only when nothing the page wrote,
// chose or knew of the picture changed (e.g. a video finished processing) does saving carry on.
describe('A draft whose version only a background write moved on', () => {
  const saved = {
    title: 'A title',
    body: 'First.',
    description: '',
    bylineName: '',
    themeIds: ['hope', 'loss'],
  };
  const read = (over: Partial<MyStory> = {}): MyStory => ({
    ...story(2, 'First.'),
    themes: [
      { id: 'loss', name: 'Loss' },
      { id: 'hope', name: 'Hope' },
    ] as MyStory['themes'],
    ...over,
  });
  const picture = {
    url: null,
    width: 900,
    height: 1200,
    path: 'stories/story_1/a.webp',
    uploaded: true,
  };

  it('counts as unchanged only when every word, theme and the picture are as this page knew them', () => {
    expect(unchangedSince(read(), saved, null)).toBe(true);
    expect(unchangedSince(read({ image: picture }), saved, picture.path)).toBe(
      true,
    );
    expect(unchangedSince(read({ title: 'Other' }), saved, null)).toBe(false);
    expect(unchangedSince(read({ body: 'Other.' }), saved, null)).toBe(false);
    expect(unchangedSince(read({ bylineName: 'Sam' }), saved, null)).toBe(
      false,
    );
    expect(unchangedSince(read({ themes: [] }), saved, null)).toBe(false);
    expect(unchangedSince(read({ image: picture }), saved, null)).toBe(false);
    expect(unchangedSince(read(), saved, picture.path)).toBe(false);
    // A picture this page never knew of: not known to be unchanged.
    expect(unchangedSince(read(), saved, undefined)).toBe(false);
  });

  it('saves again at the new version without asking', async () => {
    const { api, edits } = fakeApi(
      [story(1, 'First.'), story(2, 'First.')],
      false,
      ['stale', 3],
    );
    await refusedSave(api);

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('status').textContent).toBe('saved');
    expect(edits).toEqual([
      { version: 1, patch: { body: 'Mine.' } },
      { version: 2, patch: { body: 'Mine.' } },
    ]);
  });

  it('a real change elsewhere still asks to reload', async () => {
    const { api, edits } = fakeApi(
      [story(1, 'First.'), story(2, 'Theirs.')],
      false,
      ['stale', 3],
    );
    await refusedSave(api);

    expect(screen.getByRole('alert').textContent).toContain(
      'Reload to see the latest version.',
    );
    expect(edits).toHaveLength(1);
  });

  it('one check per refused save: refused again after it, the page asks to reload (no third try)', async () => {
    const { api, edits } = fakeApi(
      [story(1, 'First.'), story(2, 'First.'), story(3, 'First.')],
      false,
      ['stale', 'stale', 4],
    );
    await refusedSave(api);

    expect(edits.map((e) => e.version)).toEqual([1, 2]);
    expect(screen.getByRole('alert').textContent).toContain(
      'Reload to see the latest version.',
    );
  });
});

describe('Back online (REQ-SAV-007)', () => {
  const online = () =>
    act(async () => {
      window.dispatchEvent(new Event('online'));
    });

  it('a save that got no answer is sent again by itself, at its version, with no press (REQ-SAV-007)', async () => {
    const { api, edits } = fakeApi([story(1, 'First.')], false, [
      new ApiUserUnavailable('offline'),
      2,
    ]);
    await refusedSave(api);
    expect(screen.getByTestId('status').textContent).toBe('offline');

    await online();
    expect(edits).toEqual([
      { version: 1, patch: { body: 'Mine.' } },
      { version: 1, patch: { body: 'Mine.' } },
    ]);
    expect(screen.getByTestId('status').textContent).toBe('saved');
  });

  it('a story changed elsewhere meanwhile asks to reload: nothing is overwritten (REQ-SAV-007, REQ-SAV-001)', async () => {
    const { api, edits } = fakeApi(
      [story(1, 'First.'), story(2, 'Theirs.')],
      false,
      [new ApiUserUnavailable('offline'), 'stale'],
    );
    await refusedSave(api);

    await online();
    expect(screen.getByTestId('status').textContent).toBe('conflict');
    expect(screen.getByRole('alert').textContent).toContain(
      'Reload to see the latest version.',
    );
    // Sent once more at the version it had; no retry at the newer one.
    expect(edits.map((e) => e.version)).toEqual([1, 1]);
    await online();
    expect(edits).toHaveLength(2);
  });

  /** A save on its way (held), then `online` fires while it still waits for its answer. */
  async function onlineWhileSaving(answers: (number | Error)[]) {
    const { api, edits, release } = fakeApi(
      [story(1, 'First.')],
      true,
      answers,
    );
    render(<Harness api={api} />);
    expect(await screen.findByDisplayValue('First.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Your story'), {
      target: { value: 'Mine.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    });
    expect(edits).toHaveLength(1);
    await online();
    return { edits, release };
  }
  const releaseNext = (release: () => void) =>
    act(async () => {
      release();
    });

  it('back online while a save waits: when that save then gets no answer, it is sent once more by itself, at its version (REQ-SAV-007)', async () => {
    const { edits, release } = await onlineWhileSaving([
      new ApiUserUnavailable('offline'),
      2,
    ]);
    // The held save gets no answer: the page sends it again, with no edit and no other event.
    await releaseNext(release);
    expect(edits).toEqual([
      { version: 1, patch: { body: 'Mine.' } },
      { version: 1, patch: { body: 'Mine.' } },
    ]);
    await releaseNext(release);
    expect(screen.getByTestId('status').textContent).toBe('saved');
    expect(edits).toHaveLength(2);
  });

  it('one more try per time back online: no answer again leaves it kept on this device, offline, until the next (REQ-SAV-007)', async () => {
    const { edits, release } = await onlineWhileSaving([
      new ApiUserUnavailable('offline'),
      new ApiUserUnavailable('offline'),
      3,
    ]);
    await releaseNext(release);
    await releaseNext(release);
    expect(edits).toHaveLength(2);
    expect(screen.getByTestId('status').textContent).toBe('offline');

    await online();
    await releaseNext(release);
    expect(edits).toHaveLength(3);
    expect(screen.getByTestId('status').textContent).toBe('saved');
  });

  it('back online while a save waits, then offline again before it fails: nothing more is sent (REQ-SAV-007)', async () => {
    const { edits, release } = await onlineWhileSaving([
      new ApiUserUnavailable('offline'),
      2,
    ]);
    const onLine = jest.spyOn(window.navigator, 'onLine', 'get');
    onLine.mockReturnValue(false);
    try {
      await releaseNext(release);
      expect(edits).toHaveLength(1);
      expect(screen.getByTestId('status').textContent).toBe('offline');
    } finally {
      onLine.mockRestore();
    }
  });

  it('back online while a save waits, then that save is refused as changed elsewhere: it asks to reload and sends nothing more (REQ-SAV-007, REQ-SAV-001)', async () => {
    const { api, edits, release } = fakeApi(
      [story(1, 'First.'), story(2, 'Theirs.')],
      true,
      ['stale'],
    );
    render(<Harness api={api} />);
    expect(await screen.findByDisplayValue('First.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Your story'), {
      target: { value: 'Mine.' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
    });
    await online();
    await releaseNext(release);
    expect(screen.getByTestId('status').textContent).toBe('conflict');
    expect(edits).toHaveLength(1);
  });

  it('sends nothing when the server already has it all (REQ-SAV-007)', async () => {
    const { api, edits } = fakeApi([story(1, 'First.')]);
    render(<Harness api={api} />);
    expect(await screen.findByDisplayValue('First.')).toBeTruthy();
    await online();
    expect(edits).toHaveLength(0);
  });
});
