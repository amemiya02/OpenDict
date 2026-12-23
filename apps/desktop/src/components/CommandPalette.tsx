import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../i18n";
import { shortcutOf } from "../lib/keymap";
import { composing } from "../lib/text";
import { Hint, Icon } from "./kit";

/** One action the palette offers. */
export interface Command {
  /** Tells it from the others, whatever the interface language. */
  id: string;
  label: string;
  /** Its keyboard shortcut, as the interface shows it. */
  keys?: string;
  /** For a choice among several (Group, theme, language): whether it is the current one. */
  checked?: boolean;
  run: () => void;
}

/**
 * The commands that have every word of `needle` in their label, those with the words at
 * the start of the label or of a word in it first, and otherwise in the order given.
 */
export function matching(commands: Command[], needle: string): Command[] {
  const words = needle.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return commands;
  return commands
    .flatMap((command) => {
      const label = command.label.toLowerCase();
      let rank = 0;
      for (const word of words) {
        const at = label.indexOf(word);
        if (at < 0) return [];
        if (at > 0) rank += label.includes(` ${word}`) ? 1 : 2;
      }
      return [{ command, rank }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ command }) => command);
}

/**
 * The command palette: every command as a row with its shortcut, over a dimmed window.
 * Typing narrows the list, ↑ and ↓ move, Enter runs; Esc or a click outside closes. When
 * no command matches, what was typed is offered for a Lookup. Mounted while open;
 * `onClose` once it has closed (the focus is back where it was), then the command runs.
 */
export function CommandPalette({ commands, onLookUp, onClose }: { commands: Command[]; onLookUp: (text: string) => void; onClose: () => void }) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const ids = useId();
  const [needle, setNeedle] = useState("");
  const [selected, setSelected] = useState(0);
  /**
   * Closes the palette (once), hands the focus back, tells the owner and runs the chosen
   * command, if any. Not left to the `close` event: browsers queue it as a task, and
   * WebView2 was seen to hold it until the next key press, so the palette stayed "open" for
   * the window's shortcuts after Esc.
   */
  const finish = useRef<(command?: Command) => void>(() => {});

  const text = needle.trim();
  const found = matching(commands, text);
  const shown: Command[] = found.length > 0 || text === "" ? found : [{ id: "look-up", label: t.lookUpText(text), run: () => onLookUp(text) }];
  const current = Math.min(selected, shown.length - 1);
  const optionId = (index: number) => `${ids}-${index}`;

  useEffect(() => {
    const element = dialog.current!;
    // Click outside closes where <dialog closedby> is not supported yet (WebKit).
    element.setAttribute("closedby", "any");
    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const r = element.getBoundingClientRect();
      return event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom;
    };
    const down = (event: PointerEvent) => {
      pressedOutside = outside(event);
    };
    let done = false;
    finish.current = (command) => {
      if (done) return;
      done = true;
      if (element.open) element.close(); // gives the focus back, at once
      onClose();
      command?.run();
    };
    const up = (event: PointerEvent) => {
      if (pressedOutside && outside(event)) finish.current();
    };
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      element.addEventListener("pointerdown", down);
      element.addEventListener("pointerup", up);
    }
    // Esc and light dismiss: `cancel` comes at once; `close` is the fallback.
    const closed = () => finish.current();
    element.addEventListener("cancel", closed);
    element.addEventListener("close", closed);
    element.showModal();
    return () => {
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("pointerup", up);
      element.removeEventListener("cancel", closed);
      element.removeEventListener("close", closed);
    };
    // Opened once per mount; `onClose` belongs to the mount that opened it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [current, needle]);

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing(event)) {
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    const to = {
      ArrowDown: (current + 1) % shown.length,
      ArrowUp: (current - 1 + shown.length) % shown.length,
      PageDown: Math.min(current + 10, shown.length - 1),
      PageUp: Math.max(current - 10, 0),
    }[event.key];
    if (to !== undefined) setSelected(to);
    else if (event.key === "Enter") finish.current(shown[current]);
    else return;
    event.preventDefault();
  }

  return (
    <dialog
      ref={dialog}
      aria-label={t.commandPalette}
      // The window's shortcuts wait while the palette is open; zoom still works.
      onKeyDown={(event) => {
        if (!shortcutOf(event.nativeEvent)?.kind.startsWith("zoom")) event.stopPropagation();
      }}
      className="mx-auto mt-[11vh] mb-auto max-h-[min(520px,76vh)] w-[min(560px,calc(100vw-32px))] flex-col overflow-hidden rounded-sharp border border-rule bg-paper p-0 text-body text-text open:flex backdrop:bg-dim motion-safe:open:animate-drop"
    >
      <div className="flex items-center gap-sm border-b-3 border-double border-rule pr-2.5 pl-lg">
        <input
          type="text"
          role="combobox"
          aria-label={t.typeCommand}
          aria-controls={`${ids}-list`}
          aria-expanded="true"
          aria-autocomplete="list"
          aria-activedescendant={optionId(current)}
          placeholder={t.typeCommand}
          value={needle}
          onChange={(event) => {
            setNeedle(event.target.value);
            setSelected(0);
          }}
          onKeyDown={keyDown}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          className="h-11 min-w-0 flex-1 bg-transparent text-index outline-0 placeholder:text-text-secondary"
        />
        <button type="button" aria-label={t.close} onClick={() => finish.current()} className="flex h-6 items-center rounded-sharp px-1 text-text-secondary hover:bg-shade hover:text-text">
          <Hint boxed keys="Esc" />
        </button>
      </div>
      <ul
        ref={list}
        id={`${ids}-list`}
        role="listbox"
        aria-label={t.commandPalette}
        // Keep the focus in the input while a row is clicked.
        onMouseDown={(event) => event.preventDefault()}
        className="overflow-y-auto py-xs"
      >
        {shown.map((command, index) => (
          <li
            key={command.id}
            id={optionId(index)}
            role="option"
            aria-selected={index === current}
            aria-checked={command.checked}
            onClick={() => finish.current(command)}
            className="flex min-h-7.5 items-center gap-sm py-0.75 pr-3.5 pl-2.5 hover:bg-hover aria-selected:bg-shade aria-selected:font-bold"
          >
            <span className="size-4 flex-none text-here">{command.checked ? <Icon name="check" /> : null}</span>
            <span className="min-w-0 truncate">{command.label}</span>
            {command.keys ? (
              <span className="ml-auto text-text-secondary">
                <Hint boxed keys={command.keys} />
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </dialog>
  );
}
