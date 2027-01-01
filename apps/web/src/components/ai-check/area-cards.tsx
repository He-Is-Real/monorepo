'use client';

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  MouseSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { useRef, useState } from 'react';
import {
  AddName,
  DRAG_DISTANCE,
  NameInput,
} from '@/components/admin/theme-category';
import {
  Card,
  cn,
  Field,
  FieldLabel,
  Heading,
  headingVariants,
  Icon,
  Text,
  Textarea,
  textVariants,
} from '@heisreal/web-ui';
import { type FormArea, MAX_AREAS, moved, TITLE_MAX } from './config-model';

/** The areas' guidance box, by the area's id: where focus goes for a new one. */
const guidanceId = (id: string) => `area-${id}-guidance`;

let next = 0;

/**
 * The areas as cards (AIM-10): dragged by mouse to reorder with the Themes page's drag library, the
 * title clicked to rename, removed, added. The arrows move a card for touch and the keyboard, so
 * dragging is never the only way.
 */
export function AreaCards({
  areas,
  errors,
  busy,
  onChange,
}: {
  areas: FormArea[];
  /** By the area's id. */
  errors: Record<string, string>;
  busy: boolean;
  onChange: (areas: FormArea[]) => void;
}) {
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  /** Said to screen readers after the arrows move a card. */
  const [said, setSaid] = useState('');
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { distance: DRAG_DISTANCE },
    }),
  );
  const at = (id: unknown) => areas.findIndex((a) => a.id === id);
  const onDragOver = ({ active, over }: DragOverEvent) =>
    setDrag(over && { id: String(active.id), to: at(over.id) });
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDrag(null);
    if (over && over.id !== active.id && !busy)
      onChange(moved(areas, at(active.id), at(over.id)));
  };
  const move = (i: number, by: number) => {
    onChange(moved(areas, i, i + by));
    setSaid(`${areas[i].title} is now number ${i + by + 1}.`);
  };
  const dragged = drag ? areas[at(drag.id)] : undefined;

  return (
    <>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => setDrag(null)}
      >
        <ol className="space-y-4">
          {areas.map((area, i) => (
            <AreaCard
              key={area.id}
              area={area}
              error={errors[area.id]}
              busy={busy}
              lands={
                dragged && drag?.to === i && dragged.id !== area.id
                  ? {
                      title: dragged.title,
                      below: at(dragged.id) < i,
                    }
                  : null
              }
              onChange={(patch) =>
                onChange(
                  areas.map((a) => (a.id === area.id ? { ...a, ...patch } : a)),
                )
              }
              onUp={i > 0 ? () => move(i, -1) : undefined}
              onDown={i < areas.length - 1 ? () => move(i, 1) : undefined}
              onRemove={() => onChange(areas.filter((a) => a.id !== area.id))}
            />
          ))}
        </ol>
      </DndContext>
      <span role="status" className="sr-only">
        {said}
      </span>
      {areas.length < MAX_AREAS ? (
        <AddName
          label="Add an area"
          field="New area’s title"
          max={TITLE_MAX}
          onAdd={(title) => {
            // Never a saved area's key: those have no colon.
            const id = `new:${++next}`;
            onChange([...areas, { id, title, guidance: '' }]);
            // Once the card is there: the guidance is what it still needs.
            setTimeout(() => document.getElementById(guidanceId(id))?.focus());
          }}
        />
      ) : (
        <Text size="small" tone="quiet">
          {MAX_AREAS} areas is the most there can be.
        </Text>
      )}
    </>
  );
}

function AreaCard({
  area,
  error,
  busy,
  lands,
  onChange,
  onUp,
  onDown,
  onRemove,
}: {
  area: FormArea;
  error?: string;
  busy: boolean;
  /** The card being dragged would land here, above or below this one. */
  lands: { title: string; below: boolean } | null;
  onChange: (patch: Partial<Pick<FormArea, 'title' | 'guidance'>>) => void;
  onUp?: () => void;
  onDown?: () => void;
  onRemove: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const title = useRef<HTMLButtonElement>(null);
  const { setNodeRef, listeners, transform, isDragging } = useDraggable({
    id: area.id,
    disabled: busy || renaming,
  });
  const drop = useDroppable({ id: area.id });
  // Where the mouse went down: a press that ends somewhere else was a drag, not a click on the title.
  const down = useRef<{ x: number; y: number } | null>(null);
  const errorId = `area-${area.id}-error`;
  return (
    <li ref={drop.setNodeRef} className="relative">
      {lands && (
        <Text
          size="small"
          tone="quiet"
          // Over the dragged card, which covers the gap it would land in.
          data-area-lands=""
          className={cn(
            'absolute inset-x-0 z-20 flex min-h-12 items-center justify-center rounded-xl border-2 border-dashed border-brand bg-accent px-3',
            lands.below
              ? '-bottom-2 translate-y-1/2'
              : '-top-2 -translate-y-1/2',
          )}
        >
          {lands.title} lands here
        </Text>
      )}
      <Card asChild className="p-4 sm:p-5">
        <section
          ref={setNodeRef}
          aria-label={area.title}
          data-area={area.title}
          style={
            transform
              ? {
                  transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`,
                }
              : undefined
          }
          className={
            isDragging ? 'relative z-10 border-brand shadow-popover' : ''
          }
        >
          <div
            // Mouse only, as on the Themes page: the arrows are for touch and the keyboard.
            {...listeners}
            className="-mt-2 -ml-1 flex cursor-grab flex-wrap items-center gap-x-2"
          >
            <Grip />
            {renaming ? (
              <>
                <NameInput
                  label={`Rename ${area.title}`}
                  initial={area.title}
                  max={TITLE_MAX}
                  className="w-auto min-w-0 flex-[1_1_12rem]"
                  onDone={(name) => {
                    if (name && name !== area.title) onChange({ title: name });
                    setRenaming(false);
                    // Back to the title after Enter or Escape; not when another box was pressed.
                    setTimeout(() => {
                      if (document.activeElement === document.body)
                        title.current?.focus();
                    });
                  }}
                />
                <Text as="span" size="small" tone="quiet">
                  Enter keeps it, Escape cancels
                </Text>
              </>
            ) : (
              <>
                <Heading level={3} className="min-w-0">
                  <button
                    ref={title}
                    type="button"
                    id={`area-${area.id}-title`}
                    aria-label={`Rename ${area.title}`}
                    aria-describedby={error ? errorId : undefined}
                    title="Click to rename"
                    className={cn(
                      headingVariants({ size: 'sub' }),
                      'min-h-11 min-w-11 cursor-text rounded-md px-1 text-left [overflow-wrap:anywhere] decoration-brand decoration-dashed underline-offset-[0.3em] hover:underline',
                    )}
                    onMouseDown={(e) => {
                      down.current = { x: e.clientX, y: e.clientY };
                    }}
                    onClick={(e) => {
                      const from = down.current;
                      down.current = null;
                      if (
                        from &&
                        e.detail > 0 &&
                        Math.hypot(e.clientX - from.x, e.clientY - from.y) >
                          DRAG_DISTANCE
                      )
                        return;
                      setRenaming(true);
                    }}
                  >
                    {area.title}
                  </button>
                </Heading>
                <button
                  type="button"
                  aria-label={`Remove ${area.title}`}
                  onClick={onRemove}
                  className={cn(
                    textVariants({
                      size: 'small',
                      tone: 'danger',
                      weight: 'bold',
                    }),
                    'min-h-11 min-w-11 cursor-pointer rounded-md px-2 underline-offset-4 hover:underline',
                  )}
                >
                  Remove
                </button>
                <span className="ml-auto flex">
                  <MoveButton
                    icon="chevron-up"
                    label={`Move ${area.title} up`}
                    onMove={onUp}
                  />
                  <MoveButton
                    icon="chevron-down"
                    label={`Move ${area.title} down`}
                    onMove={onDown}
                  />
                </span>
              </>
            )}
          </div>
          {error && (
            <Text id={errorId} size="small" tone="danger" className="mb-2">
              {error}
            </Text>
          )}
          <div className="mt-2">
            <Field id={guidanceId(area.id)}>
              <FieldLabel>Guidance</FieldLabel>
              <Textarea
                rows={3}
                value={area.guidance}
                onChange={(e) => onChange({ guidance: e.target.value })}
              />
            </Field>
          </div>
        </section>
      </Card>
    </li>
  );
}

/** At an end it stays pressable, doing nothing, so focus isn't lost when a card gets there. */
function MoveButton({
  icon,
  label,
  onMove,
}: {
  icon: 'chevron-up' | 'chevron-down';
  label: string;
  onMove?: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={!onMove}
      onClick={onMove}
      className="inline-flex size-11 cursor-pointer items-center justify-center rounded-md hover:bg-accent aria-disabled:cursor-default aria-disabled:opacity-40 aria-disabled:hover:bg-transparent"
    >
      <Icon name={icon} tone="quiet" />
    </button>
  );
}

/** The six dots that say a card can be dragged. */
function Grip() {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex w-5 justify-center',
        textVariants({ size: 'inherit', tone: 'quiet' }),
      )}
    >
      <svg viewBox="0 0 10 16" className="h-4 w-2.5 fill-current">
        {[2.5, 8, 13.5].map((y) =>
          [2.5, 7.5].map((x) => (
            <circle key={`${x} ${y}`} cx={x} cy={y} r="1.5" />
          )),
        )}
      </svg>
    </span>
  );
}
