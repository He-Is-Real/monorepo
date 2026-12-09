'use client';

import { type ReactNode, type RefObject, useId, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Dialog,
  cn,
  Field,
  FieldLabel,
  Icon,
  Input,
  Select,
  Text,
  textVariants,
} from '@heisreal/web-ui';
import {
  confirmsDelete,
  type EditTheme,
  type Picture,
  tidyName,
} from './themes-model';

/**
 * The library's Dialog (the Filters panel's look), open while it's on the page: focus
 * starts on `initialFocus` and stays inside, Escape or the × close it, focus goes back after. A
 * click outside does nothing, so unsaved edits in it aren't lost.
 */
export function Modal({
  title,
  onClose,
  initialFocus,
  children,
}: {
  title: string;
  onClose: () => void;
  initialFocus: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      title={title}
      onClose={onClose}
      initialFocus={initialFocus}
      className="sm:w-[min(100%-4rem,28rem)]"
    >
      <div className="space-y-4">{children}</div>
    </Dialog>
  );
}

/** Tap a pill (or Enter on it): the panel (themes plan v3; dragging is never the only way). */
export function ThemePanel({
  theme,
  category,
  categories,
  onDone,
  onDelete,
  onClose,
}: {
  theme: EditTheme;
  category: string;
  categories: Picture;
  onDone: (patch: {
    name: string;
    category: string;
    highlighted: boolean;
  }) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(theme.name);
  const [where, setWhere] = useState(category);
  const [highlighted, setHighlighted] = useState(theme.highlighted);
  const first = useRef<HTMLInputElement>(null);
  return (
    <Modal title={theme.name} onClose={onClose} initialFocus={first}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const tidy = tidyName(name);
          onDone({ name: tidy || theme.name, category: where, highlighted });
        }}
      >
        <Field id={`${id}-name`}>
          <div>
            <FieldLabel>Name</FieldLabel>
            <Input
              ref={first}
              size="standard"
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        </Field>
        <Field id={`${id}-category`}>
          <div>
            <FieldLabel>Category</FieldLabel>
            <Select
              wrapperClassName="w-full"
              value={where}
              options={categories.map((c) => ({ value: c.id, label: c.name }))}
              onValueChange={setWhere}
            />
          </div>
        </Field>
        {/* A choice kept until Done, so a check box, not a switch. */}
        <Checkbox
          boxAfter
          checked={highlighted}
          onChange={(e) => setHighlighted(e.target.checked)}
          labelClassName={cn(
            'flex items-center gap-1.5',
            textVariants({ size: 'inherit', weight: 'bold' }),
          )}
        >
          <Icon name="star" tone="brand" className="size-4" />
          Highlighted
        </Checkbox>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" wrap>
            Done
          </Button>
          <Button type="button" variant="outline" wrap onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="danger" wrap onClick={onDelete}>
            Delete theme
          </Button>
        </div>
        <Text size="small" tone="quiet">
          Done keeps the change on this page until you save.
        </Text>
      </form>
    </Modal>
  );
}

/** Q2: deleting a theme needs "delete <name>" typed (checked here only). */
export function DeleteTheme({
  theme,
  onDelete,
  onClose,
}: {
  theme: EditTheme;
  onDelete: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const [typed, setTyped] = useState('');
  const ok = confirmsDelete(typed, theme.name);
  const stories = theme.storyCount;
  const first = useRef<HTMLInputElement>(null);
  return (
    <Modal
      title={`Delete “${theme.name}”?`}
      onClose={onClose}
      initialFocus={first}
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onDelete();
        }}
      >
        <p>
          {stories > 0
            ? `It’s used by ${stories} ${stories === 1 ? 'story' : 'stories'} and will be removed from them when you save.`
            : 'No story uses it.'}{' '}
          To confirm, type <strong>delete {theme.name}</strong>.
        </p>
        <div>
          <label htmlFor={id} className="sr-only">
            Type delete {theme.name}
          </label>
          <Input
            ref={first}
            size="standard"
            id={id}
            autoComplete="off"
            value={typed}
            placeholder={`delete ${theme.name}`}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" variant="danger" wrap disabled={!ok}>
            Delete theme
          </Button>
          <Button type="button" variant="outline" wrap onClick={onClose}>
            Cancel
          </Button>
        </div>
        <Text size="small" tone="quiet">
          Nothing is sent yet: it’s one of the changes Save sends.
        </Text>
      </form>
    </Modal>
  );
}
