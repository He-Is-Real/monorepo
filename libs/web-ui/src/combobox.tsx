'use client';

import * as React from 'react';
import { cn } from './cn';
import { Input } from './input';

/** One thing to choose: its words, and anything after them (a status badge). */
export type ComboboxOption = {
  value: string;
  label: string;
  detail?: React.ReactNode;
};

/** Options under a small heading; without `heading`, under none. */
export type ComboboxGroup = {
  heading?: string;
  options: readonly ComboboxOption[];
};

export type ComboboxProps = {
  id?: string;
  /** What is typed. */
  value: string;
  onValueChange: (value: string) => void;
  groups: readonly ComboboxGroup[];
  onChoose: (value: string) => void;
  /** Enter with nothing highlighted: what is typed is the answer (a link, an id). */
  onEnter?: () => void;
  /** Said under the box while it is open instead of options ("Looking…", "No story matches"). */
  message?: React.ReactNode;
  /** The box was left, or Escape pressed, without choosing. */
  onLeave?: () => void;
  /** The words searched for, bold in each option. */
  match?: string;
  placeholder?: string;
  className?: string;
};

/** `label` with the first place it holds `match` in bold, whatever the capitals. */
function Matched({ label, match }: { label: string; match?: string }) {
  const at = match ? label.toLowerCase().indexOf(match.toLowerCase()) : -1;
  if (!match || at < 0) return <>{label}</>;
  return (
    <>
      {label.slice(0, at)}
      <strong>{label.slice(at, at + match.length)}</strong>
      {label.slice(at + match.length)}
    </>
  );
}

/**
 * A text box that lists what matches as you type, to choose one: the ARIA combobox pattern. Arrow
 * keys move through the list, Enter chooses, Escape closes it; focus stays in the box. The page
 * finds the options. The story search on the AI check's page.
 */
export function Combobox({
  id,
  value,
  onValueChange,
  groups,
  onChoose,
  onEnter,
  message,
  onLeave,
  match,
  placeholder,
  className,
}: ComboboxProps) {
  const made = React.useId();
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState<string | null>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const options = groups.flatMap((g) => g.options);
  const at = options.findIndex((o) => o.value === active);
  const shown = open && (options.length > 0 || !!message);
  const optionId = (i: number) => `${made}-option-${i}`;

  const move = (to: number) => {
    setOpen(true);
    const next = options[(to + options.length) % options.length];
    if (!next) return;
    setActive(next.value);
    list.current
      ?.querySelector(`#${CSS.escape(optionId(options.indexOf(next)))}`)
      ?.scrollIntoView({ block: 'nearest' });
  };
  const close = () => {
    setOpen(false);
    setActive(null);
  };
  const choose = (chosen: string) => {
    close();
    onChoose(chosen);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    // These keys choose or drop a word being composed, not an option.
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      move(at < 0 ? (down ? 0 : -1) : at + (down ? 1 : -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown && at >= 0) choose(options[at].value);
      else onEnter?.();
    } else if (e.key === 'Escape' && shown) {
      e.preventDefault();
      close();
      onLeave?.();
    }
  };

  let index = -1;
  return (
    <div className={cn('relative', className)} data-slot="combobox">
      <Input
        id={id}
        size="standard"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown && options.length > 0}
        aria-controls={shown && options.length > 0 ? `${made}-list` : undefined}
        aria-activedescendant={shown && at >= 0 ? optionId(at) : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => {
          setOpen(true);
          setActive(null);
          onValueChange(e.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          close();
          onLeave?.();
        }}
      />
      {shown && (
        <div
          ref={list}
          // Pressing in the list must not take focus from the box: that would close the list first.
          onMouseDown={(e) => e.preventDefault()}
          className="absolute inset-x-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-popover"
        >
          {message && (
            <p
              role="status"
              className="px-3 py-2.5 text-sm text-secondary-text"
            >
              {message}
            </p>
          )}
          {options.length > 0 && (
            <div id={`${made}-list`} role="listbox" aria-label="Matches">
              {groups.map((group, g) => (
                <div
                  key={group.heading ?? g}
                  role="group"
                  aria-label={group.heading}
                >
                  {group.heading && group.options.length > 0 && (
                    <p
                      aria-hidden="true"
                      className="px-3 pt-2.5 pb-1 text-xs font-semibold text-secondary-text"
                    >
                      {group.heading}
                    </p>
                  )}
                  {group.options.map((option) => {
                    const i = ++index;
                    return (
                      <div
                        key={option.value}
                        id={optionId(i)}
                        role="option"
                        aria-selected={i === at}
                        onMouseMove={() => setActive(option.value)}
                        onClick={() => choose(option.value)}
                        className="flex min-h-11 cursor-pointer flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-1.5 aria-selected:bg-accent"
                      >
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <Matched label={option.label} match={match} />
                        </span>
                        {option.detail}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
