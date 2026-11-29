import React, { useEffect, useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApiUserUnavailable, StaleVersion } from '@/lib/api-user';
import { DraftConflict } from './draft-conflict';
import type { MyStory, ShareApi } from './share-api';
import { useDraft } from './use-draft';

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

function fakeApi(reads: (MyStory | Error)[]) {
  const edits: { version: number; patch: Record<string, unknown> }[] = [];
  const api = {
    story: jest.fn(async () => {
      const next = reads.length > 1 ? reads.shift() : reads[0];
      if (next instanceof Error) throw next;
      return next as MyStory;
    }),
    edit: jest.fn(
      async (_id: string, version: number, patch: Record<string, unknown>) => {
        edits.push({ version, patch });
        throw stale();
      },
    ),
    create: jest.fn(),
  } as unknown as ShareApi;
  return { api, edits };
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

  it('Reload puts the latest version on the page and drops this page’s changes', async () => {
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
    expect(
      Object.keys(window.sessionStorage).filter((k) => k.includes('story_1')),
    ).toEqual([]);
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
});
