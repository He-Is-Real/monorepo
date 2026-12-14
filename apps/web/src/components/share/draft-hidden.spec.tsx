import React, { Activity } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ApiUserUnavailable } from '@/lib/api-user';
import { track, underway } from './draft-sends';
import { sendKept } from './draft-unsent';
import type { ShareApi } from './share-api';
import { useDraft } from './use-draft';

// REQ-SAV-007, REQ-SAV-001 (DH13): Next keeps a page the person moved away from mounted but
// hidden (cacheComponents, React's Activity). A page's resend can then create the share page's
// story and save its words while that page is out of sight. In the browser the hidden page
// usually makes the create itself, so the resend making it is set up here exactly.

const OWNER = 'person_1';

function fakeApi() {
  const edits: { id: string; version: number; body: unknown }[] = [];
  let version = 0;
  const gates: { create?: Promise<void>; edit?: Promise<void> } = {};
  const api = {
    create: jest.fn(async () => {
      await gates.create;
      version = 1;
      return { id: 'story_1', version };
    }),
    edit: jest.fn(
      async (id: string, at: number, patch: Record<string, unknown>) => {
        edits.push({ id, version: at, body: patch.body });
        await gates.edit;
        if (at !== version) throw new Error(`stale: ${at} at ${version}`);
        version++;
        return { id, version };
      },
    ),
    story: jest.fn(),
  } as unknown as ShareApi;
  /** The next create (or save) waits until the answer is let through. */
  const hold = (what: 'create' | 'edit') => {
    let go = () => undefined as void;
    gates[what] = new Promise<void>((r) => (go = r));
    return () => {
      gates[what] = undefined;
      go();
    };
  };
  return { api, edits, hold };
}

function Writing({ api }: { api: ShareApi }) {
  const draft = useDraft(api, OWNER);
  return (
    <>
      <input
        aria-label="Title"
        value={draft.fields.title}
        onChange={(e) => draft.update({ title: e.target.value })}
      />
      <textarea
        aria-label="Your story"
        value={draft.fields.body}
        onChange={(e) => draft.update({ body: e.target.value })}
      />
      <button type="button" onClick={() => void draft.flush()}>
        Save now
      </button>
      <p data-testid="status">{draft.status}</p>
    </>
  );
}

function Page({ api, shown }: { api: ShareApi; shown: boolean }) {
  return (
    <Activity mode={shown ? 'visible' : 'hidden'}>
      <Writing api={api} />
    </Activity>
  );
}

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

const saveNow = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
  });

/**
 * A story typed while its create got no answer, then the page hidden. A page's resend sends the
 * create, which waits; meanwhile the share page is shown, more words typed, and hidden again.
 * Answers the resend (tracked as the page's resend tracks it) and a way to let the create answer.
 */
async function createdWhileHidden(fake: ReturnType<typeof fakeApi>) {
  (fake.api.create as jest.Mock).mockRejectedValueOnce(
    new ApiUserUnavailable('No answer'),
  );
  const view = render(<Page api={fake.api} shown />);
  type('Title', 'Written offline');
  type('Your story', 'First.');
  await saveNow();
  expect(screen.getByTestId('status').textContent).toBe('offline');
  view.rerender(<Page api={fake.api} shown={false} />);

  const letCreate = fake.hold('create');
  const resend = track(
    OWNER,
    null,
    sendKept(fake.api, OWNER, null, { current: true }),
  );
  view.rerender(<Page api={fake.api} shown />);
  type('Your story', 'First. More.');
  view.rerender(<Page api={fake.api} shown={false} />);
  return { view, resend, letCreate };
}

beforeEach(() => window.sessionStorage.clear());

describe('The share page out of sight while its story is made by a page’s resend', () => {
  it('shown again after the create and its save, goes on from the story made: one create, saved at its version, no ask to reload (REQ-SAV-007, REQ-SAV-001, REQ-SAV-003)', async () => {
    const fake = fakeApi();
    const { view, resend, letCreate } = await createdWhileHidden(fake);
    letCreate();
    await act(async () => {
      await resend;
    });
    expect(fake.edits).toEqual([
      { id: 'story_1', version: 1, body: 'First. More.' },
    ]);

    view.rerender(<Page api={fake.api} shown />);
    type('Your story', 'First. More. Again.');
    await saveNow();
    expect(fake.api.create).toHaveBeenCalledTimes(2); // the one with no answer, then the resend's
    expect(fake.edits.at(-1)).toEqual({
      id: 'story_1',
      version: 2,
      body: 'First. More. Again.',
    });
    expect(screen.getByTestId('status').textContent).toBe('saved');
  });

  it('the save after the create is that story’s one save under way, found by its id (REQ-SAV-007, REQ-SAV-001)', async () => {
    const fake = fakeApi();
    const letSave = fake.hold('edit');
    const { resend, letCreate } = await createdWhileHidden(fake);
    letCreate();
    // The create answered; its save of the words typed since is on its way.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(fake.edits).toHaveLength(1);
    expect(underway(OWNER, 'story_1')).toBeDefined();
    letSave();
    await act(async () => {
      await resend;
    });
    expect(underway(OWNER, 'story_1')).toBeUndefined();
  });
});

describe('The share page in sight while a page’s resend makes its story', () => {
  it('words typed while the save after the create is on its way win: they reach the server, and nothing is left kept or asked to reload (REQ-SAV-007, REQ-SAV-001, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    (fake.api.create as jest.Mock).mockRejectedValueOnce(
      new ApiUserUnavailable('No answer'),
    );
    render(<Page api={fake.api} shown />);
    type('Title', 'Written offline');
    type('Your story', 'First.');
    await saveNow();
    expect(screen.getByTestId('status').textContent).toBe('offline');

    // The resend's create waits; more words meanwhile, so the save after it sends them.
    const letCreate = fake.hold('create');
    const letSave = fake.hold('edit');
    const resend = track(
      OWNER,
      null,
      sendKept(fake.api, OWNER, null, { current: true }),
    );
    type('Your story', 'First. More.');
    letCreate();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(fake.edits).toEqual([
      { id: 'story_1', version: 1, body: 'First. More.' },
    ]);

    // That save on its way, the page still holding a story not created yet: newer words.
    type('Your story', 'First. More. New words.');
    const saving = saveNow();
    letSave();
    await act(async () => {
      await resend;
    });
    await saving;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'value',
      'First. More. New words.',
    );
    expect(fake.edits.at(-1)).toEqual({
      id: 'story_1',
      version: 2,
      body: 'First. More. New words.',
    });
    expect(fake.api.create).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('status').textContent).toBe('saved');
    const kept = Object.keys(window.sessionStorage).filter(
      (k) => !k.includes(':known:'),
    );
    expect(kept).toEqual([]);
  });
  it('words typed after the resend made the story and saved everything reach the server too, with no ask to reload (REQ-SAV-007, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    (fake.api.create as jest.Mock).mockRejectedValueOnce(
      new ApiUserUnavailable('No answer'),
    );
    render(<Page api={fake.api} shown />);
    type('Title', 'Written offline');
    type('Your story', 'First.');
    await saveNow();
    await act(async () => {
      await track(
        OWNER,
        null,
        sendKept(fake.api, OWNER, null, { current: true }),
      );
    });
    expect(fake.edits).toEqual([]);

    // The page still holds a story not created yet: newer words, then a save.
    type('Your story', 'First. Then.');
    await saveNow();
    expect(fake.api.create).toHaveBeenCalledTimes(2);
    expect(fake.edits).toEqual([
      { id: 'story_1', version: 1, body: 'First. Then.' },
    ]);
    expect(screen.getByTestId('status').textContent).toBe('saved');
    const kept = Object.keys(window.sessionStorage).filter(
      (k) => !k.includes(':known:'),
    );
    expect(kept).toEqual([]);
  });
});
