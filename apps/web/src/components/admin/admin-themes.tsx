'use client';

import {
  DndContext,
  type DragEndEvent,
  MouseSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AdminAccess } from '@/components/admin/admin-access';
import { emptyAnswer, staffProblem } from '@/components/admin/staff-problem';
import { Notice, Text } from '@heisreal/web-ui';
import { type ApiUser, StaleVersion } from '@/lib/api-user';
import {
  type AdminThemes as Loaded,
  changesBetween,
  type EditTheme,
  fromApi,
  OTHER,
  type Picture,
  sorted,
  toSave,
} from './themes-model';
import {
  AddName,
  CategorySection,
  DRAG_DISTANCE,
  Locked,
} from './theme-category';
import { DeleteTheme, ThemePanel } from './theme-dialogs';
import { ConfirmSave, SaveBar, SaveProblem } from './themes-save';

/**
 * /admin/themes (themes plan v3): every category and its themes for Admin and above (api-admin
 * checks it too). Every change is held on the page until Save changes, which sends the whole
 * picture at the version loaded.
 */
export function AdminThemes({ apiAdminUrl }: { apiAdminUrl?: string }) {
  return (
    <AdminAccess apiAdminUrl={apiAdminUrl}>
      {(client) => <ThemesLoader client={client} />}
    </AdminAccess>
  );
}

/** What failed, when the themes can't be shown. */
const LOAD_FAILED = 'The themes couldn’t be loaded.';

function ThemesLoader({ client }: { client: ApiUser }) {
  const [loaded, setLoaded] = useState<
    | { status: 'loading' }
    | { status: 'failed'; message: ReactNode }
    | { status: 'ready'; data: Loaded; at: number }
  >({ status: 'loading' });
  const [saved, setSaved] = useState(false);
  const load = useRef(0);

  const refresh = useCallback(() => {
    const mine = ++load.current;
    client.get<Loaded>('/v1/admin/themes').then(
      ({ data, reference }) => {
        if (load.current !== mine) return;
        setLoaded(
          data
            ? { status: 'ready', data, at: mine }
            : {
                status: 'failed',
                message: staffProblem(emptyAnswer(reference), LOAD_FAILED),
              },
        );
      },
      (err: unknown) => {
        if (load.current === mine)
          setLoaded({
            status: 'failed',
            message: staffProblem(err, LOAD_FAILED),
          });
      },
    );
  }, [client]);
  useEffect(() => {
    refresh();
  }, [refresh]);

  if (loaded.status === 'loading')
    return <Text tone="quiet">Loading the themes…</Text>;
  if (loaded.status === 'failed')
    return (
      <Notice kind="danger" as="p" role="alert">
        {loaded.message}
      </Notice>
    );
  return (
    <Editor
      // Every load starts the page again from what the server holds.
      key={loaded.at}
      loaded={loaded.data}
      saved={saved}
      reload={() => {
        setSaved(false);
        refresh();
      }}
      save={async (picture) => {
        await client.command('/v1/admin/themes', {
          method: 'PUT',
          body: toSave(picture),
          version: loaded.data.version,
        });
        setSaved(true);
        refresh();
      }}
    />
  );
}

type Dialog =
  | { kind: 'panel'; id: string }
  | { kind: 'delete'; id: string }
  | { kind: 'confirm' }
  | null;

type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'error'; message: ReactNode }
  | { kind: 'stale' };

let next = 0;
const newId = () => `new-${++next}`;

function Editor({
  loaded,
  saved,
  reload,
  save,
}: {
  loaded: Loaded;
  saved: boolean;
  reload: () => void;
  save: (picture: Picture) => Promise<void>;
}) {
  const start = useMemo(() => fromApi(loaded), [loaded]);
  const [picture, setPicture] = useState<Picture>(start);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const changes = useMemo(
    () => changesBetween(start, picture),
    [start, picture],
  );
  const count = changes.length;

  // Only the browser's own "Leave site?" (closing the tab, reloading); links inside the
  // site just leave.
  useEffect(() => {
    if (count === 0) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [count]);

  const view = sorted(picture);
  const theme = (id: string) => {
    for (const c of picture) {
      const t = c.themes.find((x) => x.id === id);
      if (t) return { theme: t, category: c };
    }
    return null;
  };

  const change = (next: Picture) => {
    setPicture(next);
    if (status.kind === 'error') setStatus({ kind: 'idle' });
  };
  /** Changes a theme: its name, whether it's highlighted, or its category. */
  const updateTheme = (
    id: string,
    patch: Partial<Pick<EditTheme, 'name' | 'highlighted' | 'deleted'>> & {
      category?: string;
    },
  ) => {
    const found = theme(id);
    if (!found) return;
    const { category = found.category.id, ...rest } = patch;
    const updated = { ...found.theme, ...rest };
    change(
      picture.map((c) => ({
        ...c,
        themes: [
          ...c.themes.filter((t) => t.id !== id),
          ...(c.id === category ? [updated] : []),
        ],
      })),
    );
  };
  const deleteTheme = (id: string) => {
    if (id.startsWith('new-'))
      change(
        picture.map((c) => ({
          ...c,
          themes: c.themes.filter((t) => t.id !== id),
        })),
      );
    else updateTheme(id, { deleted: true });
  };
  const addTheme = (category: string, name: string, highlighted: boolean) =>
    change(
      picture.map((c) =>
        c.id === category
          ? {
              ...c,
              themes: [
                ...c.themes,
                {
                  id: newId(),
                  name,
                  highlighted,
                  storyCount: 0,
                  deleted: false,
                },
              ],
            }
          : c,
      ),
    );
  /** Plan v3: a deleted category's themes move to Other, not highlighted. */
  const deleteCategory = (id: string) => {
    const gone = picture.find((c) => c.id === id);
    if (!gone || id === OTHER) return;
    change(
      picture
        .filter((c) => c.id !== id)
        .map((c) =>
          c.id === OTHER
            ? {
                ...c,
                themes: [
                  ...c.themes,
                  ...gone.themes.map((t) => ({ ...t, highlighted: false })),
                ],
              }
            : c,
        ),
    );
  };

  const sensors = useSensors(
    // Dragging is for a desktop mouse only; phones and keyboards use the panel.
    useSensor(MouseSensor, {
      activationConstraint: { distance: DRAG_DISTANCE },
    }),
  );
  const busy = status.kind === 'busy';
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || busy) return;
    const [category, section] = String(over.id).split('|');
    updateTheme(String(active.id), {
      category,
      highlighted: section === 'highlighted',
    });
  };

  async function doSave() {
    setDialog(null);
    setStatus({ kind: 'busy' });
    try {
      await save(picture);
    } catch (err) {
      setStatus(
        err instanceof StaleVersion
          ? { kind: 'stale' }
          : {
              kind: 'error',
              message: staffProblem(err, 'The themes couldn’t be saved.'),
            },
      );
    }
  }

  const open = dialog && 'id' in dialog ? theme(dialog.id) : null;

  return (
    <div>
      {saved && count === 0 && (
        <Notice
          kind="success"
          as="p"
          role="status"
          className="mb-6"
          data-save-status="done"
        >
          Saved. Everyone sees the new themes now.
        </Notice>
      )}
      <Locked.Provider value={busy}>
        {/* While saving, every control here is disabled (Locked above for dragging). */}
        <fieldset
          disabled={busy}
          aria-busy={busy}
          className="m-0 min-w-0 border-0 p-0"
        >
          <DndContext sensors={sensors} onDragEnd={onDragEnd}>
            <div className="space-y-8">
              {view.map((c) => (
                <CategorySection
                  key={c.id}
                  category={c}
                  editing={editing}
                  onEdit={setEditing}
                  onRename={(id, name) => updateTheme(id, { name })}
                  onOpen={(id) => setDialog({ kind: 'panel', id })}
                  onDelete={(id) => setDialog({ kind: 'delete', id })}
                  onUndo={(id) => updateTheme(id, { deleted: false })}
                  onAdd={(name, highlighted) =>
                    addTheme(c.id, name, highlighted)
                  }
                  onRenameCategory={(name) =>
                    change(
                      picture.map((x) => (x.id === c.id ? { ...x, name } : x)),
                    )
                  }
                  onDeleteCategory={() => deleteCategory(c.id)}
                />
              ))}
            </div>
          </DndContext>
          <div className="mt-8">
            <AddName
              label="Create category"
              field="New category’s name"
              onAdd={(name) =>
                change([...picture, { id: newId(), name, themes: [] }])
              }
            />
          </div>
        </fieldset>
      </Locked.Provider>

      {(status.kind === 'error' || status.kind === 'stale') && (
        <SaveProblem status={status} reload={reload} />
      )}

      <SaveBar
        changes={changes}
        busy={busy}
        stale={status.kind === 'stale'}
        onDiscard={() => {
          setPicture(start);
          setEditing(null);
          setStatus({ kind: 'idle' });
        }}
        onSave={() => setDialog({ kind: 'confirm' })}
      />

      {dialog?.kind === 'panel' && open && (
        <ThemePanel
          theme={open.theme}
          category={open.category.id}
          categories={view}
          onDone={(patch) => {
            updateTheme(open.theme.id, patch);
            setDialog(null);
          }}
          onDelete={() => setDialog({ kind: 'delete', id: open.theme.id })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && open && (
        <DeleteTheme
          theme={open.theme}
          onDelete={() => {
            deleteTheme(open.theme.id);
            setDialog(null);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'confirm' && (
        <ConfirmSave
          changes={changes}
          onSave={() => void doSave()}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
