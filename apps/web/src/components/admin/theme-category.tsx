'use client';

import { useDraggable, useDroppable } from '@dnd-kit/core';
import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useRef,
  useState,
} from 'react';
import {
  Card,
  chipVariants,
  cn,
  Heading,
  Icon,
  Input,
  Text,
  textLinkVariants,
  textVariants,
} from '@heisreal/web-ui';
import { useLimitedField } from '@/lib/limited-field';
import {
  type EditTheme,
  NAME_MAX,
  OTHER,
  type Picture,
  tidyName,
} from './themes-model';

/**
 * While a save (and the reload after it) is in flight, nothing on the page can change: the
 * reload starts the page again from what the server holds, so a change made meanwhile would be
 * lost without a word.
 */
export const Locked = createContext(false);

/** How far (px) the mouse moves before a press on a pill becomes a drag. */
export const DRAG_DISTANCE = 6;

/** A theme's pill: the browse chip's shape, its name and its delete cross inside. */
const PILL = cn(
  chipVariants({ padding: 'none' }),
  textVariants({ size: 'inherit', tone: 'normal' }),
);
/** A category's Rename and Delete category: small links on their own. */
const SMALL_BUTTON = cn(
  'justify-center rounded-md px-2',
  textLinkVariants({ kind: 'standalone' }),
  textVariants({ size: 'small' }),
);
const SMALL_DANGER_BUTTON = cn(
  'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-2 underline-offset-4 hover:underline',
  textVariants({ size: 'small', tone: 'danger', weight: 'bold' }),
);

export function CategorySection({
  category,
  editing,
  onEdit,
  onRename,
  onOpen,
  onDelete,
  onUndo,
  onAdd,
  onRenameCategory,
  onDeleteCategory,
}: {
  category: Picture[number];
  editing: string | null;
  onEdit: (id: string | null) => void;
  onRename: (id: string, name: string) => void;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onUndo: (id: string) => void;
  onAdd: (name: string, highlighted: boolean) => void;
  onRenameCategory: (name: string) => void;
  onDeleteCategory: () => void;
}) {
  const id = useId();
  const [renaming, setRenaming] = useState(false);
  const other = category.id === OTHER;
  const highlighted = category.themes.filter((t) => t.highlighted);
  const rest = category.themes.filter((t) => !t.highlighted);
  const pills = (themes: EditTheme[]) =>
    themes.map((t) => (
      <li key={t.id} className="max-w-full">
        <Pill
          theme={t}
          editing={editing === t.id}
          onEdit={() => onEdit(t.id)}
          onRename={(name) => {
            if (name && name !== t.name) onRename(t.id, name);
            onEdit(null);
          }}
          onOpen={() => onOpen(t.id)}
          onDelete={() => onDelete(t.id)}
          onUndo={() => onUndo(t.id)}
        />
      </li>
    ));
  return (
    <Card asChild className="p-4 sm:p-6">
      <section
        aria-labelledby={id}

        data-category={category.name}
      >
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          {renaming ? (
            <NameInput
              label={`Rename ${category.name}`}
              initial={category.name}
              onDone={(name) => {
                if (name && name !== category.name) onRenameCategory(name);
                setRenaming(false);
              }}
            />
          ) : (
            <Heading
              level={2}
              size="sub"
              id={id}
              className="[overflow-wrap:anywhere]"
            >
              {category.name}
            </Heading>
          )}
          {other ? (
            <Text size="small" tone="quiet">
              Fixed · themes land here when their category is deleted
            </Text>
          ) : (
            !renaming && (
              <span className="flex flex-wrap">
                <button
                  type="button"
                  className={SMALL_BUTTON}
                  onClick={() => setRenaming(true)}
                  aria-label={`Rename ${category.name}`}
                >
                  Rename
                </button>
                <button
                  type="button"
                  className={SMALL_DANGER_BUTTON}
                  onClick={onDeleteCategory}
                  aria-label={`Delete category ${category.name}`}
                >
                  Delete category
                </button>
              </span>
            )
          )}
        </div>
        <Zone
          id={`${category.id}|highlighted`}
          icon="star"
          label={`Highlighted · ${highlighted.length || 'none'}`}
          empty="Nothing highlighted: these show first wherever people choose themes."
          addLabel={`Add a highlighted theme to ${category.name}`}
          onAdd={(name) => onAdd(name, true)}
        >
          {pills(highlighted)}
        </Zone>
        <Zone
          id={`${category.id}|rest`}
          label="Other themes"
          addLabel={`Add a theme to ${category.name}`}
          onAdd={(name) => onAdd(name, false)}
        >
          {pills(rest)}
        </Zone>
      </section>
    </Card>
  );
}

/** A section a pill can be dragged into: a category's Highlighted themes, or its others. */
function Zone({
  id,
  icon,
  label,
  empty,
  addLabel,
  onAdd,
  children,
}: {
  id: string;
  /** Before the label (the star of Highlighted). */
  icon?: 'star';
  label: string;
  empty?: string;
  addLabel: string;
  onAdd: (name: string) => void;
  /** The pills, each in its `li`. */
  children: ReactNode[];
}) {
  const { setNodeRef, isOver } = useDroppable({ id });
  const labelId = useId();
  return (
    <div
      ref={setNodeRef}
      data-zone={id}
      className={`mt-2 rounded-xl border-2 p-2 ${isOver ? 'border-dashed border-brand bg-accent' : 'border-transparent'}`}
    >
      <Text
        as="h3"
        size="small"
        tone="quiet"
        id={labelId}
        className="mb-2 flex items-center gap-1.5"
      >
        {icon && <Icon name={icon} tone="brand" className="size-4" />}
        {label}
      </Text>
      {children.length === 0 && empty && (
        <Text size="small" tone="quiet" className="mb-2">
          {empty}
        </Text>
      )}
      <ul aria-labelledby={labelId} className="flex flex-wrap gap-2">
        {children}
        <li>
          <AddName
            ariaLabel={addLabel}
            field="New theme’s name"
            onAdd={onAdd}
          />
        </li>
      </ul>
    </div>
  );
}

/** Whether this click came from a mouse on a desktop (else the panel opens). */
const clickedWithMouse = (e: React.MouseEvent) =>
  e.detail > 0 && window.matchMedia('(pointer: fine)').matches;

function Pill({
  theme,
  editing,
  onEdit,
  onRename,
  onOpen,
  onDelete,
  onUndo,
}: {
  theme: EditTheme;
  editing: boolean;
  onEdit: () => void;
  onRename: (name: string) => void;
  onOpen: () => void;
  onDelete: () => void;
  onUndo: () => void;
}) {
  const locked = useContext(Locked);
  const { setNodeRef, listeners, transform, isDragging } = useDraggable({
    id: theme.id,
    disabled: theme.deleted || editing || locked,
  });
  // Where the mouse went down: a press that ends somewhere else was a drag, not a click on the
  // name (else every drop would open the name for editing).
  const down = useRef<{ x: number; y: number } | null>(null);
  if (editing)
    return (
      <NameInput
        label={`Rename ${theme.name}`}
        initial={theme.name}
        onDone={onRename}
      />
    );
  return (
    <span
      ref={setNodeRef}
      // Mouse only: no keyboard drag attributes; Enter opens the panel instead.
      {...listeners}
      data-theme={theme.name}
      data-deleted={theme.deleted ? '' : undefined}
      style={
        transform
          ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }
          : undefined
      }
      className={`${PILL} ${isDragging ? 'relative z-10 shadow-lg' : ''} ${theme.deleted ? 'opacity-60' : ''}`}
    >
      <button
        type="button"
        className={`min-h-11 min-w-11 truncate rounded-l-full pl-4 pr-1 text-left ${theme.deleted ? `${textVariants({ size: 'inherit', tone: 'quiet' })} line-through` : ''}`}
        disabled={theme.deleted}
        aria-haspopup="dialog"
        onMouseDown={(e) => {
          down.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          const from = down.current;
          down.current = null;
          if (!clickedWithMouse(e)) return onOpen();
          if (
            from &&
            Math.hypot(e.clientX - from.x, e.clientY - from.y) > DRAG_DISTANCE
          )
            return;
          onEdit();
        }}
      >
        {theme.name}
        {theme.deleted && (
          <span className="sr-only"> (deleted when you save)</span>
        )}
      </button>
      {theme.deleted ? (
        <button
          type="button"
          className={cn(
            'inline-flex size-11 shrink-0 items-center justify-center rounded-r-full',
            textLinkVariants(),
            'no-underline',
          )}
          aria-label={`Undo deleting ${theme.name}`}
          onClick={onUndo}
        >
          <Icon name="undo" />
        </button>
      ) : (
        <button
          type="button"
          className={`inline-flex size-11 shrink-0 items-center justify-center rounded-r-full ${textVariants({ size: 'inherit', tone: 'quiet' })}`}
          aria-label={`Delete ${theme.name}`}
          onClick={onDelete}
        >
          <Icon name="close" />
        </button>
      )}
    </span>
  );
}

/** A name being typed: Enter or leaving keeps it (tidied), Escape cancels. */
export function NameInput({
  label,
  initial,
  onDone,
  max = NAME_MAX,
  className = 'w-56 max-w-full rounded-full',
}: {
  label: string;
  initial: string;
  /** The most characters. */
  max?: number;
  /** Layout only. */
  className?: string;
  onDone: (name: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const field = useLimitedField(value, max, (name) =>
    setValue(name.replace(/^\s+/u, '')),
  );
  const done = useRef(false);
  const finish = (name: string) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <Input
      size="standard"
      autoFocus
      aria-label={label}
      {...field}
      onBlur={(e) => {
        // A word still being composed goes in the box first, so the box has the whole name.
        field.onBlur(e);
        finish(tidyName(e.currentTarget.value));
      }}
      onKeyDown={(e) => {
        // Enter and Escape here choose or drop the word being composed, not the name.
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(tidyName(value));
        }
        if (e.key === 'Escape') finish(initial);
      }}
      className={className}
    />
  );
}

/** A plus (and words, if any): a box for a new name, added on Enter. */
export function AddName({
  label,
  ariaLabel,
  field,
  onAdd,
  max,
}: {
  /** Words after the plus; without them, `ariaLabel` names the button. */
  label?: string;
  ariaLabel?: string;
  field: string;
  onAdd: (name: string) => void;
  /** The most characters. */
  max?: number;
}) {
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <NameInput
        label={field}
        initial=""
        max={max}
        onDone={(name) => {
          if (name) onAdd(name);
          setOpen(false);
        }}
      />
    );
  return (
    <button
      type="button"
      className={chipVariants({ add: true })}
      aria-label={ariaLabel}
      onClick={() => setOpen(true)}
    >
      <Icon name="plus" className="size-4" />
      {label}
    </button>
  );
}
