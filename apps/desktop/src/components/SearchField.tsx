import type { KeyboardEvent, Ref } from "react";
import { useI18n } from "../i18n";
import { composing } from "../lib/text";
import { LIST_ID } from "./HeadwordColumn";
import { Icon } from "./kit";

/**
 * The slip of India Paper set into the cover band. It drives the window from the keyboard:
 * what the reader types is their query, ↑ and ↓ move through the headwords, Enter commits
 * and Page Up and Down turn the page beneath it. Nothing happens while an IME is composing;
 * the composed text counts once it is done.
 */
export function SearchField({
  value,
  activeOption,
  onType,
  onQuery,
  onMove,
  onCommit,
  onPage,
  onForget,
  onBlur,
  compact = false,
  ref,
}: {
  value: string;
  /** The id of the current headword's row, if any. */
  activeOption?: string;
  /** The text changed, mid-composition. */
  onType: (text: string) => void;
  /** The reader's query changed. */
  onQuery: (query: string) => void;
  onMove: (by: number) => void;
  onCommit: () => void;
  /** Scrolls the page by a screen, up (-1) or down (1). */
  onPage: (by: 1 | -1) => void;
  /** Shift+Delete, where the list can forget its current headword. */
  onForget?: () => void;
  onBlur?: () => void;
  /** The Mini Window's field: it fills its band and has no headword column to drive. */
  compact?: boolean;
  ref?: Ref<HTMLInputElement>;
}) {
  const { t } = useI18n();

  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing(event)) {
      // Enter that confirms an IME composition must not submit (WebKit reports it as a keydown).
      if (event.key === "Enter") event.preventDefault();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return; // the window's shortcuts
    if (event.key === "ArrowDown") onMove(1);
    else if (event.key === "ArrowUp") onMove(-1);
    else if (event.key === "PageDown") onPage(1);
    else if (event.key === "PageUp") onPage(-1);
    else if (event.key === "Delete" && event.shiftKey && onForget) onForget();
    else return;
    event.preventDefault();
  }

  return (
    <form
      role="search"
      // Where the cover band drags the window, the slip of paper set into it does not.
      data-tauri-drag-region="false"
      onSubmit={(event) => {
        event.preventDefault();
        onCommit();
      }}
      className={`flex min-w-0 items-center gap-xs rounded-sharp bg-field pr-1.5 pl-0.5 text-field-text focus-within:outline focus-within:outline-offset-1 focus-within:outline-on-cover ${compact ? "h-control flex-1" : "h-8 w-155 shrink"}`}
    >
      <button
        type="submit"
        aria-label={t.lookUp}
        className="grid size-row flex-none place-items-center rounded-sharp text-field-text-secondary hover:bg-field-hover hover:text-field-text"
      >
        <Icon name="search" />
      </button>
      <input
        ref={ref}
        type="text"
        aria-label={t.typeWord}
        {...(compact
          ? { role: "searchbox" }
          : { role: "combobox", "aria-controls": LIST_ID, "aria-expanded": true, "aria-autocomplete": "list" as const, "aria-activedescendant": activeOption })}
        placeholder={t.typeWord}
        value={value}
        onChange={(event) => (composing(event) ? onType : onQuery)(event.target.value)}
        onCompositionEnd={(event) => onQuery(event.currentTarget.value)}
        onKeyDown={keyDown}
        onBlur={onBlur}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus
        // The serif sits low in its line; the padding brings its letters to the middle.
        className={`h-full min-w-0 flex-1 bg-transparent px-1 pb-1.5 font-serif outline-0 placeholder:font-sans placeholder:text-lead placeholder:text-field-text-secondary ${compact ? "text-index" : "text-search"}`}
      />
    </form>
  );
}
