import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/utils/cn";

// The list over the composer that `/` commands and `@` files share: ↑↓ move, Enter or Tab take
// one, Esc closes it. Focus stays in the composer; the list follows through aria-activedescendant.

export interface Suggestion {
  key: string;
  label: string;
  icon?: ReactNode;
  detail?: string;
  tag?: string;
}

/**
 * `pending` shows a line in place of the items (e.g. while searching); the list then still owns
 * Enter and Tab, so a quick Enter neither sends the message nor picks a result for older text.
 */
export function useSuggestions<T extends Suggestion>(
  items: T[],
  onPick: (item: T) => void,
  onDismiss: () => void,
  resetOn: unknown,
  pending?: string,
) {
  const id = useId();
  const [index, setIndex] = useState(0);
  const open = items.length > 0;
  const waiting = !open && !!pending;
  const active = Math.min(index, Math.max(items.length - 1, 0));
  useEffect(() => setIndex(0), [resetOn]);

  /** Handles the list's keys; returns true when the key was the list's. */
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (waiting && !event.nativeEvent.isComposing) {
      if (event.key === "Escape") onDismiss();
      else if (!((event.key === "Enter" && !event.shiftKey && !event.altKey) || event.key === "Tab")) return false;
      event.preventDefault();
      return true;
    }
    if (!open || event.nativeEvent.isComposing) return false;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      event.preventDefault();
      setIndex((active + step + items.length) % items.length);
      return true;
    }
    if ((event.key === "Enter" && !event.shiftKey && !event.altKey) || event.key === "Tab") {
      event.preventDefault();
      onPick(items[active]);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onDismiss();
      return true;
    }
    return false;
  }

  const list = open ? (
    <SuggestionList id={id} label="Suggestions" items={items} active={active} onHover={setIndex} onPick={onPick} />
  ) : waiting ? (
    <div role="status" className={cn(LIST_CLASS, "px-3 py-2 text-[13px] text-muted-foreground")}>
      {pending}
    </div>
  ) : null;
  const inputProps = {
    role: "combobox" as const,
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": open ? id : undefined,
    "aria-activedescendant": open ? `${id}-${active}` : undefined,
  };
  return { list, onKeyDown, inputProps, open: open || waiting };
}

const LIST_CLASS =
  "absolute inset-x-0 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-xl bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10";

function SuggestionList<T extends Suggestion>({
  id,
  label,
  items,
  active,
  onHover,
  onPick,
}: {
  id: string;
  label: string;
  items: T[];
  active: number;
  onHover: (index: number) => void;
  onPick: (item: T) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label={label}
      className={LIST_CLASS}
    >
      {items.map((item, i) => (
        <div
          key={item.key}
          id={`${id}-${i}`}
          data-index={i}
          role="option"
          aria-selected={i === active}
          // Keep focus (and the IME) in the composer.
          onMouseDown={(event) => {
            event.preventDefault();
            onPick(item);
          }}
          onMouseMove={() => i !== active && onHover(i)}
          className={cn(
            "flex h-8 cursor-default items-center gap-3 rounded-md px-2.5 text-[13px] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
            i === active && "bg-muted",
          )}
        >
          {item.icon}
          <span className="shrink-0 font-medium">{item.label}</span>
          <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.detail}</span>
          {item.tag && <span className="shrink-0 text-[11px] text-muted-foreground">{item.tag}</span>}
        </div>
      ))}
    </div>
  );
}
