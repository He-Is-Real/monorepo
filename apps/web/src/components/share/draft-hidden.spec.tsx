import React, { Activity } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import {
  ApiUserProblem,
  ApiUserUnavailable,
  StaleVersion,
} from '@/lib/api-user';
import { isRefused } from './draft-retry';
import { track, underway } from './draft-sends';
import { sendKept } from './draft-unsent';
import {
  EMPTY_FIELDS,
  type MyStory,
  type ShareApi,
  type StoryFields,
} from './share-api';
import { useDraft } from './use-draft';
import { forgetShareStorageExcept } from '@/lib/share-storage';

// REQ-SAV-007, REQ-SAV-001 (DH13): Next keeps a page the person moved away from mounted but
// hidden (cacheComponents, React's Activity). A page's resend can then create or save the share
// page's draft while that page is out of sight. Shown again, the share page waits for that send,
// then opens the draft afresh, as on a first visit, so it never writes over a send it didn't
// start. In the browser the hidden page usually makes the create itself, so the resend making
// it is set up here exactly.

const OWNER = 'person_1';
/** A draft of theirs that nothing here changes. */
const ANOTHER = 'story_2';

/** A stub of api-user's own-story calls, keeping one story as the server would. */
function fakeApi() {
  const edits: {
    id: string;
    version: number;
    patch: Record<string, unknown>;
  }[] = [];
  const server: {
    version: number;
    fields: StoryFields | null;
    status: MyStory['status'];
  } = { version: 0, fields: null, status: 'editing' };
  const gates: {
    create?: Promise<void>;
    edit?: Promise<void>;
    story?: Promise<void>;
  } = {};
  const api = {
    create: jest.fn(async (sent: StoryFields) => {
      await gates.create;
      server.version = 1;
      server.fields = { ...sent };
      return { id: 'story_1', version: 1 };
    }),
    edit: jest.fn(
      async (id: string, at: number, patch: Record<string, unknown>) => {
        edits.push({ id, version: at, patch });
        await gates.edit;
        if (server.status !== 'editing')
          throw new ApiUserProblem({
            type: 'about:blank',
            title: 'Locked',
            status: 409,
            code: 'story_locked',
          });
        if (at !== server.version)
          throw new StaleVersion({
            type: 'about:blank',
            title: 'Stale',
            status: 412,
          });
        server.version++;
        const was = server.fields as StoryFields;
        server.fields = {
          ...was,
          ...patch,
          bylineName: (patch.bylineName ?? was.bylineName) as string,
        };
        return { id, version: server.version };
      },
    ),
    story: jest.fn(async (id: string): Promise<MyStory> => {
      await gates.story;
      const another = id === ANOTHER;
      const f = another
        ? { ...EMPTY_FIELDS, title: 'Another', body: 'Another draft.' }
        : (server.fields as StoryFields);
      return {
        id,
        version: another ? 1 : server.version,
        status: another ? 'editing' : server.status,
        title: f.title,
        description: f.description,
        body: f.body,
        bylineName: f.bylineName || null,
        primaryFormat: 'written',
        media: [],
        image: null,
        themes: [],
        submittedAt: null,
        updatedAt: '2026-12-14T00:00:00Z',
      };
    }),
  } as unknown as ShareApi;
  /** The next create (or save) waits until the answer is let through. */
  const hold = (what: 'create' | 'edit' | 'story') => {
    let go = () => undefined as void;
    gates[what] = new Promise<void>((r) => (go = r));
    return () => {
      gates[what] = undefined;
      go();
    };
  };
  return { api, edits, server, hold };
}

function Writing({ api }: { api: ShareApi }) {
  const draft = useDraft(api, OWNER);
  return (
    <>
      <input
        aria-label="Title"
        value={draft.fields.title}
        readOnly={draft.catchingUp}
        onChange={(e) => draft.update({ title: e.target.value })}
      />
      <textarea
        aria-label="Your story"
        value={draft.fields.body}
        readOnly={draft.catchingUp}
        onChange={(e) => draft.update({ body: e.target.value })}
      />
      <textarea
        aria-label="Description"
        value={draft.fields.description}
        readOnly={draft.catchingUp}
        onChange={(e) => draft.update({ description: e.target.value })}
      />
      <button type="button" onClick={() => void draft.flush()}>
        Save now
      </button>
      <button type="button" onClick={() => void draft.load('story_1')}>
        Continue
      </button>
      <button type="button" onClick={() => draft.forget('story_1')}>
        Sent
      </button>
      <button type="button" onClick={() => void draft.load(ANOTHER)}>
        Continue another
      </button>
      <button type="button" onClick={() => draft.forget(ANOTHER)}>
        Sent another
      </button>
      <button type="button" onClick={() => void draft.startNew('written')}>
        Write my story
      </button>
      <button type="button" onClick={() => void draft.reload()}>
        Reload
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
const valueOf = (label: string) =>
  (screen.getByLabelText(label) as HTMLInputElement).value;
const status = () => screen.getByTestId('status').textContent;

const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });

/** Lets every answer already given be heard. */
const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });

/** What this tab keeps of the person's stories, apart from what it knows of them (no words). */
const keptKeys = () =>
  Object.keys(window.sessionStorage).filter((k) => !k.includes(':known:'));

/** A story typed while its create got no answer, then the page put out of sight. */
async function offlineStory(
  fake: ReturnType<typeof fakeApi>,
  fields: { body: string; description?: string },
) {
  (fake.api.create as jest.Mock).mockRejectedValueOnce(
    new ApiUserUnavailable('No answer'),
  );
  const view = render(<Page api={fake.api} shown />);
  type('Title', 'Written offline');
  type('Your story', fields.body);
  if (fields.description) type('Description', fields.description);
  await press('Save now');
  expect(status()).toBe('offline');
  view.rerender(<Page api={fake.api} shown={false} />);
  return view;
}

/** A page's resend of `id`'s kept copy, tracked as the page's resend tracks it. */
const resendOf = (fake: ReturnType<typeof fakeApi>, id: string | null) =>
  track(OWNER, id, sendKept(fake.api, OWNER, id, { current: true }));

beforeEach(() => {
  forgetShareStorageExcept(null);
  window.sessionStorage.clear();
});

describe('The share page shown again while a page’s resend sends its draft', () => {
  it('waits for that send, without taking typing, then goes on from the story made: one create, saved at its version (REQ-SAV-007, REQ-SAV-001, REQ-SAV-003)', async () => {
    const fake = fakeApi();
    const view = await offlineStory(fake, { body: 'First.' });
    const letCreate = fake.hold('create');
    const resend = resendOf(fake, null);
    view.rerender(<Page api={fake.api} shown />);
    await settle();

    // That send is under way: the page shows it saving and takes no typing.
    expect(status()).toBe('saving');
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'readOnly',
      true,
    );
    type('Your story', 'First. More.');
    expect(valueOf('Your story')).toBe('First.');

    letCreate();
    await act(async () => {
      await resend;
    });
    await settle();
    expect(screen.getByLabelText('Your story')).toHaveProperty(
      'readOnly',
      false,
    );
    expect(status()).toBe('saved');

    type('Your story', 'First. More.');
    await press('Save now');
    expect(fake.api.create).toHaveBeenCalledTimes(2); // the one with no answer, then the resend's
    expect(fake.edits).toEqual([
      { id: 'story_1', version: 1, patch: { body: 'First. More.' } },
    ]);
    expect(status()).toBe('saved');
    expect(keptKeys()).toEqual([]);
  });

  it('a save of its own changed back before it answers ends with the page and the server the same (REQ-SAV-001, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const view = await offlineStory(fake, { body: 'First.' });
    const resend = resendOf(fake, null);
    view.rerender(<Page api={fake.api} shown />);
    await act(async () => {
      await resend;
    });
    await settle();

    const letSave = fake.hold('edit');
    type('Your story', 'First. More.');
    await press('Save now');
    expect(fake.edits).toHaveLength(1); // on its way, its answer held
    type('Your story', 'First.');
    await press('Save now');
    letSave();
    await settle();

    expect(valueOf('Your story')).toBe('First.');
    expect(fake.server.fields?.body).toBe('First.');
    expect(status()).toBe('saved');
    expect(keptKeys()).toEqual([]);
  });

  it('a field cleared after the resend made the story is cleared on the server too (REQ-SAV-007, REQ-SAV-001)', async () => {
    const fake = fakeApi();
    const view = await offlineStory(fake, {
      body: 'First.',
      description: 'Remove me',
    });
    await resendOf(fake, null);
    expect(fake.server.fields?.description).toBe('Remove me');
    view.rerender(<Page api={fake.api} shown />);
    await settle();

    type('Description', '');
    await press('Save now');
    expect(fake.server.fields?.description).toBe('');
    expect(status()).toBe('saved');
  });

  it('a draft the resend saved at a newer version while the page was out of sight is saved at that version, with no ask to reload (REQ-SAV-007, REQ-SAV-001)', async () => {
    const fake = fakeApi();
    fake.server.version = 1;
    fake.server.fields = {
      title: 'Written before',
      body: 'First.',
      description: '',
      bylineName: '',
      themeIds: [],
    };
    const view = render(<Page api={fake.api} shown />);
    await press('Continue');
    expect(valueOf('Your story')).toBe('First.');
    (fake.api.edit as jest.Mock).mockRejectedValueOnce(
      new ApiUserUnavailable('No answer'),
    );
    type('Your story', 'First. Mine.');
    await press('Save now');
    expect(status()).toBe('offline');
    view.rerender(<Page api={fake.api} shown={false} />);

    await resendOf(fake, 'story_1');
    expect(fake.server).toMatchObject({ version: 2 });
    view.rerender(<Page api={fake.api} shown />);
    await settle();

    type('Your story', 'First. Mine. More.');
    await press('Save now');
    expect(fake.edits.at(-1)).toEqual({
      id: 'story_1',
      version: 2,
      patch: { body: 'First. Mine. More.' },
    });
    expect(status()).toBe('saved');
  });

  it('the save after the create is that story’s one save under way, found by its id (REQ-SAV-007, REQ-SAV-001)', async () => {
    const fake = fakeApi();
    await offlineStory(fake, { body: 'First.' });
    // Words kept after the create was sent, so a save follows it.
    const key = `heisreal:share:${OWNER}:new`;
    const kept = JSON.parse(window.sessionStorage.getItem(key) ?? '{}');
    const letCreate = fake.hold('create');
    const letSave = fake.hold('edit');
    const resend = resendOf(fake, null);
    window.sessionStorage.setItem(
      key,
      JSON.stringify({ ...kept, local: { ...kept.local, body: 'More.' } }),
    );
    letCreate();
    await settle();
    expect(fake.edits).toHaveLength(1);
    expect(underway(OWNER, 'story_1')).toBeDefined();
    letSave();
    await act(async () => {
      await resend;
    });
    expect(underway(OWNER, 'story_1')).toBeUndefined();
  });
});

describe('A draft sent', () => {
  it('leaves nothing of it in this tab, what the tab knew of it included', async () => {
    const fake = fakeApi();
    render(<Page api={fake.api} shown />);
    type('Title', 'Written online');
    type('Your story', 'First.');
    await press('Save now');
    expect(status()).toBe('saved');
    expect(Object.keys(window.sessionStorage).length).toBeGreaterThan(0);
    await press('Sent');
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });
});

describe('The share page shown again after a save of its own answered out of sight', () => {
  /** Draft `story_1` at version 1 on our server, with "First.", carried on in the page. */
  async function carriedOn(fake: ReturnType<typeof fakeApi>) {
    fake.server.version = 1;
    fake.server.fields = {
      title: 'Written before',
      body: 'First.',
      description: '',
      bylineName: '',
      themeIds: [],
    };
    const view = render(<Page api={fake.api} shown />);
    await press('Continue');
    expect(valueOf('Your story')).toBe('First.');
    return view;
  }

  it('words changed back while that save was on its way are sent: the page and our server end the same (REQ-SAV-001, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const view = await carriedOn(fake);
    const letSave = fake.hold('edit');
    type('Your story', 'First. More.');
    await press('Save now');
    expect(fake.edits).toHaveLength(1);
    type('Your story', 'First.'); // as saved before: nothing kept on this device
    view.rerender(<Page api={fake.api} shown={false} />);
    letSave();
    await settle();
    expect(fake.server.fields?.body).toBe('First. More.');

    view.rerender(<Page api={fake.api} shown />);
    await settle();
    await press('Save now');
    await settle();
    expect(valueOf('Your story')).toBe('First.');
    expect(fake.server.fields?.body).toBe('First.');
    expect(status()).toBe('saved');
  });

  it('asked to reload, it still asks when shown again during a page’s resend of that draft, and Reload works (REQ-SAV-001, REQ-SAV-007)', async () => {
    const fake = fakeApi();
    const view = await carriedOn(fake);
    // Changed elsewhere meanwhile.
    fake.server.version = 2;
    fake.server.fields = { ...fake.server.fields!, body: 'Theirs.' };
    type('Your story', 'Mine.');
    await press('Save now');
    await settle();
    expect(status()).toBe('conflict');

    view.rerender(<Page api={fake.api} shown={false} />);
    const letSave = fake.hold('edit');
    const resend = resendOf(fake, 'story_1');
    view.rerender(<Page api={fake.api} shown />);
    await settle();
    expect(status()).toBe('conflict');
    letSave();
    await act(async () => {
      await resend.catch(() => undefined);
    });
    await settle();
    expect(status()).toBe('conflict');

    await press('Reload');
    await settle();
    expect(valueOf('Your story')).toBe('Theirs.');
    expect(status()).toBe('saved');
  });

  it('words the browser’s storage refused are what a page’s resend sends, and stay on the page (REQ-SAV-007, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const view = await carriedOn(fake);
    (fake.api.edit as jest.Mock).mockRejectedValueOnce(
      new ApiUserUnavailable('No answer'),
    );
    type('Your story', 'First. Mine.');
    await press('Save now');
    expect(status()).toBe('offline');
    // Storage refuses this one write: what it holds is the older copy.
    const write = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });
    type('Your story', 'First. Mine. Newest.');
    write.mockRestore();
    view.rerender(<Page api={fake.api} shown={false} />);

    await resendOf(fake, 'story_1');
    expect(fake.server.fields?.body).toBe('First. Mine. Newest.');
    view.rerender(<Page api={fake.api} shown />);
    await settle();
    await settle();

    expect(valueOf('Your story')).toBe('First. Mine. Newest.');
    expect(fake.server.fields?.body).toBe('First. Mine. Newest.');
    expect(status()).toBe('saved');
  });

  it('signed out while a read and a save of the draft are on their way: their answers keep nothing in this tab (REQ-SAV-007)', async () => {
    const fake = fakeApi();
    const view = await carriedOn(fake);
    const letSave = fake.hold('edit');
    type('Your story', 'First. More.');
    await press('Save now');
    expect(fake.edits).toHaveLength(1);
    const letRead = fake.hold('story');
    await press('Continue'); // read again, held
    type('Your story', 'First.'); // as saved: nothing kept
    // Signed out: the page goes, and the tab forgets everything the share flow kept.
    view.unmount();
    forgetShareStorageExcept(null);
    letRead();
    await settle();
    letSave();
    await settle();
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });

  it('signed out while only a read of the draft is on its way: its answer keeps nothing in this tab (REQ-SAV-007)', async () => {
    const fake = fakeApi();
    const view = await carriedOn(fake);
    const letRead = fake.hold('story');
    await press('Continue');
    view.unmount();
    forgetShareStorageExcept(null);
    letRead();
    await settle();
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });

  it('words changed back to what was saved, when the device couldn’t forget the older copy: a page’s resend never sends that copy (REQ-SAV-007, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const view = await carriedOn(fake);
    (fake.api.edit as jest.Mock).mockRejectedValueOnce(
      new ApiUserUnavailable('No answer'),
    );
    type('Your story', 'First. Older edit.');
    await press('Save now');
    expect(status()).toBe('offline');
    // Back to what was saved; the device refuses to forget the older copy.
    const forget = jest
      .spyOn(Storage.prototype, 'removeItem')
      .mockImplementation(() => {
        throw new Error('SecurityError');
      });
    type('Your story', 'First.');
    forget.mockRestore();
    view.rerender(<Page api={fake.api} shown={false} />);

    await resendOf(fake, 'story_1');
    expect(fake.edits).toHaveLength(0); // the one with no answer was never heard
    view.rerender(<Page api={fake.api} shown />);
    await settle();
    await press('Save now');

    expect(valueOf('Your story')).toBe('First.');
    expect(fake.server.fields?.body).toBe('First.');
    expect(status()).toBe('saved');
  });
});

describe('Signed out while the share page is still on screen', () => {
  // Sign out clears the tab's share keys on the click, before the page goes.
  const signOut = () => act(async () => forgetShareStorageExcept(null));

  async function carriedOn(fake: ReturnType<typeof fakeApi>) {
    fake.server.version = 1;
    fake.server.fields = {
      title: 'Written before',
      body: 'First.',
      description: '',
      bylineName: '',
      themeIds: [],
    };
    render(<Page api={fake.api} shown />);
    await press('Continue');
    expect(valueOf('Your story')).toBe('First.');
  }

  it('a create refused after it keeps nothing in this tab (REQ-SAV-007)', async () => {
    const fake = fakeApi();
    let refuse = () => undefined as void;
    (fake.api.create as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((_, no) => {
          refuse = () =>
            no(
              new ApiUserProblem({
                type: 'about:blank',
                title: 'Not allowed',
                status: 422,
              }),
            );
        }),
    );
    render(<Page api={fake.api} shown />);
    type('Title', 'Mine');
    type('Your story', 'Words.');
    await press('Save now');
    await signOut();
    refuse();
    await settle();
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });

  it('a save refused as changed, then its read, keep nothing in this tab (REQ-SAV-007, REQ-SAV-001)', async () => {
    const fake = fakeApi();
    await carriedOn(fake);
    // Moved on elsewhere with the same words (as a video finishing would).
    fake.server.version = 2;
    const letRead = fake.hold('story');
    type('Your story', 'First. More.');
    await press('Save now');
    await settle();
    expect(fake.api.story).toHaveBeenCalledTimes(2);
    await signOut();
    letRead();
    await settle();
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });

  it('a save answered after it keeps nothing in this tab (REQ-SAV-007)', async () => {
    const fake = fakeApi();
    await carriedOn(fake);
    const letSave = fake.hold('edit');
    type('Your story', 'First. More.');
    await press('Save now');
    type('Your story', 'First. More. Most.');
    await signOut();
    letSave();
    await settle();
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });
});

describe('The share page going on from a story this tab already made, its read when shown again failed', () => {
  /**
   * The resend made the story (its "First." sent); the page comes back holding it as not created,
   * its first read fails, and the read its save then makes waits. Answers how to let that through.
   */
  async function readingAgain(fake: ReturnType<typeof fakeApi>) {
    const view = await offlineStory(fake, { body: 'First.' });
    await resendOf(fake, null);
    (fake.api.story as jest.Mock).mockRejectedValueOnce(
      new ApiUserUnavailable('No answer'),
    );
    const letRead = fake.hold('story');
    view.rerender(<Page api={fake.api} shown />);
    await settle();
    expect(fake.api.story).toHaveBeenCalledTimes(2);
    expect(status()).toBe('saving');
    return { view, letRead };
  }
  const NEW = `heisreal:share:${OWNER}:new`;

  it('that read fails too: the words stay, and the next save goes on from the story made (REQ-SAV-007, REQ-SAV-003)', async () => {
    const fake = fakeApi();
    const view = await offlineStory(fake, { body: 'First.' });
    await resendOf(fake, null);
    (fake.api.story as jest.Mock)
      .mockRejectedValueOnce(new ApiUserUnavailable('No answer'))
      .mockRejectedValueOnce(new ApiUserUnavailable('No answer'));
    view.rerender(<Page api={fake.api} shown />);
    await settle();
    expect(status()).toBe('offline');
    expect(valueOf('Your story')).toBe('First.');

    type('Your story', 'First. More.');
    await press('Save now');
    await settle();
    expect(status()).toBe('saved');
    expect(fake.api.create).toHaveBeenCalledTimes(2); // the one with no answer, then the resend's
    expect(fake.edits).toEqual([
      { id: 'story_1', version: 1, patch: { body: 'First. More.' } },
    ]);
    expect(keptKeys()).toEqual([]);
  });

  it('words typed while it is read are kept and saved on the story made (REQ-SAV-007, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const { letRead } = await readingAgain(fake);
    type('Your story', 'First. Typed meanwhile.');
    letRead();
    await settle();
    expect(valueOf('Your story')).toBe('First. Typed meanwhile.');
    expect(fake.server.fields?.body).toBe('First. Typed meanwhile.');
    expect(fake.api.create).toHaveBeenCalledTimes(2);
    expect(status()).toBe('saved');
    expect(keptKeys()).toEqual([]);
  });

  it('sent for review elsewhere, with words typed while it is read: nothing of it is left in this tab, and it is never created again (REQ-SAV-008, REQ-SAV-003)', async () => {
    const fake = fakeApi();
    const { letRead } = await readingAgain(fake);
    fake.server.status = 'pending';
    type('Your story', 'First. Typed meanwhile.');
    expect(keptKeys()).toEqual([NEW]);
    letRead();
    await settle();
    expect(status()).toBe('submitted');
    expect(Object.keys(window.sessionStorage)).toEqual([]);
    // The save its typing set off finds it sent, too.
    await press('Save now');
    await settle();
    expect(status()).toBe('submitted');
    expect(fake.api.create).toHaveBeenCalledTimes(2);
    expect(Object.keys(window.sessionStorage)).toEqual([]);
  });

  it('sent for review elsewhere: another new story kept in this tab stays (REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const { letRead } = await readingAgain(fake);
    fake.server.status = 'pending';
    const other = JSON.stringify({ createKey: 'another-story' });
    window.sessionStorage.setItem(NEW, other);
    letRead();
    await settle();
    expect(status()).toBe('submitted');
    expect(window.sessionStorage.getItem(NEW)).toBe(other);
  });
});

describe('A story not created yet, left within the pause after typing', () => {
  afterEach(() => jest.useRealTimers());

  it.each([
    [
      'the page shown again',
      (v: ReturnType<typeof render>, api: ShareApi) => {
        v.rerender(<Page api={api} shown={false} />);
        v.rerender(<Page api={api} shown />);
      },
    ],
    [
      'the page loaded again',
      (v: ReturnType<typeof render>, api: ShareApi) => {
        v.unmount();
        render(<Page api={api} shown />);
      },
    ],
  ])(
    'is saved when “Write my story” is pressed, which opens an empty one: %s (REQ-SHR-172, REQ-SHR-034)',
    async (_, comeBack) => {
      const fake = fakeApi();
      jest.useFakeTimers();
      const tick = (ms: number) =>
        act(async () => {
          await jest.advanceTimersByTimeAsync(ms);
        });
      const view = render(<Page api={fake.api} shown />);
      type('Title', 'Mine');
      type('Your story', 'Words.');
      comeBack(view, fake.api);
      await tick(5_000);
      // The header sends it (leave-warning.ts), which isn't on this page.
      expect(fake.api.create).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Write my story' }));
      await tick(0);
      expect(valueOf('Your story')).toBe('');
      expect(fake.server.fields).toMatchObject({
        title: 'Mine',
        body: 'Words.',
      });
      expect(status()).toBe('idle');
      expect(fake.api.create).toHaveBeenCalledTimes(1);
    },
  );
});

it('“Write my story” pressed between two tries of a story never saved sends it and opens an empty one; failing again, its words stay (REQ-SHR-172, REQ-SHR-173)', async () => {
  const fake = fakeApi();
  const view = await offlineStory(fake, { body: 'First.' });
  view.rerender(<Page api={fake.api} shown />);
  (fake.api.create as jest.Mock).mockRejectedValueOnce(
    new ApiUserUnavailable('No answer'),
  );
  await press('Write my story');
  await settle();
  expect(valueOf('Your story')).toBe('First.');
  expect(status()).toBe('offline');
  expect(fake.api.create).toHaveBeenCalledTimes(2);

  await press('Write my story');
  await settle();
  expect(valueOf('Your story')).toBe('');
  expect(fake.server.fields?.body).toBe('First.');
  expect(fake.api.create).toHaveBeenCalledTimes(3);
});

describe('A story not created yet, and another draft opened in the same tab', () => {
  const NEW = `heisreal:share:${OWNER}:new`;
  const bodyKept = (key: string) =>
    JSON.parse(window.sessionStorage.getItem(key) ?? 'null')?.local.body;

  it('its create, answered after another story took its place in the tab, moves only its own words (REQ-SHR-034, REQ-SAV-003)', async () => {
    const fake = fakeApi();
    await offlineStory(fake, { body: 'First.' });
    const letCreate = fake.hold('create');
    const resend = resendOf(fake, null);
    const kept = JSON.parse(window.sessionStorage.getItem(NEW) ?? '');
    const other = JSON.stringify({
      ...kept,
      createKey: 'another-story',
      createSent: null,
      local: { ...kept.local, body: 'Another story.' },
    });
    window.sessionStorage.setItem(NEW, other);
    letCreate();
    await act(async () => {
      await resend;
    });
    expect(fake.server.fields?.body).toBe('First.');
    expect(fake.edits).toEqual([]);
    expect(window.sessionStorage.getItem(NEW)).toBe(other);
  });

  it('refused after another story took its place in the tab, leaves that story as it is (REQ-SHR-034, REQ-ERR-038)', async () => {
    const fake = fakeApi();
    await offlineStory(fake, { body: 'First.' });
    let refuse = () => undefined as void;
    (fake.api.create as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((_, no) => {
          refuse = () =>
            no(
              new ApiUserProblem({
                type: 'about:blank',
                title: 'Full',
                status: 409,
                code: 'draft_limit_reached',
              }),
            );
        }),
    );
    const resend = resendOf(fake, null).catch(() => undefined);
    const other = JSON.stringify({
      ...JSON.parse(window.sessionStorage.getItem(NEW) ?? ''),
      createKey: 'another-story',
    });
    window.sessionStorage.setItem(NEW, other);
    refuse();
    await act(async () => {
      await resend;
    });
    expect(window.sessionStorage.getItem(NEW)).toBe(other);
    expect(isRefused(OWNER, null)).toBe(false);
  });

  it('sent by itself while another draft opens, then “Write my story”: the wait is for it, and what is typed next is a story of its own (REQ-SHR-172, REQ-SHR-034)', async () => {
    const fake = fakeApi();
    const view = await offlineStory(fake, { body: 'First.' });
    const letCreate = fake.hold('create');
    const resend = resendOf(fake, null);
    view.rerender(<Page api={fake.api} shown />);
    await press('Continue another');
    expect(valueOf('Your story')).toBe('Another draft.');

    await press('Write my story');
    letCreate();
    await act(async () => {
      await resend;
    });
    await settle();
    expect(valueOf('Your story')).toBe('');
    type('Your story', 'A new one.');
    await settle();
    expect(fake.server.fields?.body).toBe('First.');
    expect(fake.edits).toEqual([]);
    expect(bodyKept(NEW)).toBe('A new one.');
  });

  it('its words, not complete enough to save, open again on “Write my story” after another draft was open (REQ-SHR-034)', async () => {
    const fake = fakeApi();
    render(<Page api={fake.api} shown />);
    type('Your story', 'No title yet.');
    await press('Continue another');
    await press('Write my story');
    await settle();
    expect(valueOf('Your story')).toBe('No title yet.');
    expect(bodyKept(NEW)).toBe('No title yet.');
  });

  it('its words stay in the tab when another draft is sent for review (REQ-SHR-034)', async () => {
    const fake = fakeApi();
    render(<Page api={fake.api} shown />);
    type('Your story', 'No title yet.');
    await press('Continue another');
    await press('Sent another');
    expect(bodyKept(NEW)).toBe('No title yet.');
  });
});

it('a create refused because its key made another story, answered after signing out, is not sent again (REQ-SAV-007)', async () => {
  const fake = fakeApi();
  let refuse = () => undefined as void;
  (fake.api.create as jest.Mock).mockImplementationOnce(
    () =>
      new Promise((_, no) => {
        refuse = () =>
          no(
            new ApiUserProblem({
              type: 'about:blank',
              title: 'Key used',
              status: 422,
              code: 'idempotency_key_reused',
            }),
          );
      }),
  );
  render(<Page api={fake.api} shown />);
  type('Title', 'Mine');
  type('Your story', 'Words.');
  await press('Save now');
  await act(async () => forgetShareStorageExcept(null));
  refuse();
  await settle();
  expect(fake.api.create).toHaveBeenCalledTimes(1);
  expect(Object.keys(window.sessionStorage)).toEqual([]);
});

describe('Typing that goes on through every round of a save', () => {
  afterEach(() => jest.useRealTimers());

  it.each([
    ['with no pause until the last round has answered', 0, 'Words 3'],
    ['with a pause in each round', 1_300, 'Words 3'],
    ['but nothing typed in the last round', 0, 'Words 2'],
  ])(
    '%s: the page never stays on saving, and ends saved with every word (REQ-SAV-002)',
    async (_, pause, last) => {
      const fake = fakeApi();
      // Each call waits until the test answers it.
      const waiting: (() => void)[] = [];
      const answer = () => waiting.shift()?.();
      const { create, edit } = fake.api;
      const held =
        <A extends unknown[], R>(call: (...a: A) => Promise<R>) =>
        async (...a: A) => {
          await new Promise<void>((r) => waiting.push(r));
          return call(...a);
        };
      fake.api.create = held(create);
      fake.api.edit = held(edit);
      jest.useFakeTimers();
      const tick = (ms: number) =>
        act(async () => {
          await jest.advanceTimersByTimeAsync(ms);
        });
      render(<Page api={fake.api} shown />);
      type('Title', 'Mine');
      type('Your story', 'Words');
      fireEvent.click(screen.getByRole('button', { name: 'Save now' }));
      await tick(0);
      // The create, then two saves of what was typed since: the three rounds.
      for (const round of [1, 2, 3]) {
        expect(waiting).toHaveLength(1);
        if (`Words ${round}` <= last) type('Your story', `Words ${round}`);
        await tick(pause);
        answer();
        await tick(0);
      }
      // All three used. The typing pause ends: its save goes, if there is anything left to save.
      await tick(1_200);
      answer();
      await tick(0);
      expect(waiting).toHaveLength(0);
      expect(status()).toBe('saved');
      expect(fake.server.fields?.body).toBe(last);
      expect(keptKeys()).toEqual([]);
    },
  );
});
