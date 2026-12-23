import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useI18n } from "../i18n";
import { hintOf } from "../lib/keymap";
import { languageOf } from "../lib/text";
import { Icon } from "./kit";

/** One row: a headword and, for suggestions, how many Dictionaries have it. */
export interface ColumnItem {
  headword: string;
  count?: number;
}

/** What the column lists: suggestions for what the reader typed, History, or the chosen Word Book. */
export type ColumnList = "suggestions" | "history" | "wordBook";

/** Height of one row (--spacing-row). */
const ROW = 26;
/** Ask for more headwords when the reader scrolls within this many rows of the end. */
const NEAR_END = 20;
/** Rows are drawn in steps of this many, a step beyond what shows, so most scrolling draws nothing. */
const STEP = 20;

export const LIST_ID = "headwords";
export const COLUMN_ID = "headword-column";
export const optionId = (index: number) => `headword-${index}`;

/** The rows to draw of a list that may hold every word ever looked up. */
function useRowsShown(list: RefObject<HTMLElement | null>, count: number) {
  const [{ from, to }, setRange] = useState({ from: 0, to: 3 * STEP });
  const measure = useCallback(() => {
    const element = list.current;
    if (!element) return;
    const top = Math.floor(element.scrollTop / ROW / STEP) * STEP;
    const next = { from: Math.max(0, top - STEP), to: top + Math.ceil(element.clientHeight / ROW / STEP) * STEP + 2 * STEP };
    setRange((range) => (range.from === next.from && range.to === next.to ? range : next));
  }, [list]);
  return { from: Math.min(from, count), to: Math.min(to, count), measure };
}

/**
 * The headword column: a title, an optional note line and a list of headwords. The search
 * field drives it from the keyboard; rows can also be clicked. The tabs at its foot choose
 * the list.
 */
export function HeadwordColumn({
  title,
  action,
  note,
  items,
  selected,
  empty,
  list,
  onList,
  onPick,
  onForget,
  onNeedMore,
  open,
}: {
  title: string;
  /** What can be done with the whole list, beside its title. */
  action?: ReactNode;
  note?: ReactNode;
  items: ColumnItem[];
  /** The current row, or -1. */
  selected: number;
  /** What the column says without items. */
  empty: string;
  /** The list whose tab is pressed. */
  list: ColumnList;
  onList: (list: ColumnList) => void;
  onPick: (index: number) => void;
  /** Takes a headword out of the list, where that can be done. */
  onForget?: { label: (headword: string) => string; run: (headword: string) => void };
  onNeedMore?: () => void;
  /** In a narrow window the column is an overlay, shown over the page only while open. */
  open: boolean;
}) {
  const { t } = useI18n();
  const listRef = useRef<HTMLUListElement>(null);
  const { from, to, measure } = useRowsShown(listRef, items.length);

  const needMore = useRef(onNeedMore);
  useEffect(() => {
    needMore.current = onNeedMore;
  });

  const look = useCallback(() => {
    measure();
    const element = listRef.current;
    if (!element || element.clientHeight === 0) return;
    if (element.scrollTop + element.clientHeight >= element.scrollHeight - NEAR_END * ROW) needMore.current?.();
  }, [measure]);

  // A fresh list starts at its top.
  const first = items[0]?.headword;
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [first, list]);

  // The current row stays in view. It may not be drawn yet, so its place is reckoned.
  useLayoutEffect(() => {
    const element = listRef.current;
    if (!element || selected < 0) return;
    const top = selected * ROW;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW > element.scrollTop + element.clientHeight) element.scrollTop = top + ROW - element.clientHeight;
  }, [selected, first, list]);

  useLayoutEffect(look, [look, items, selected]);

  // A taller or shorter window shows more or fewer rows.
  useEffect(() => {
    if (!listRef.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(look);
    observer.observe(listRef.current);
    return () => observer.disconnect();
  }, [look]);

  return (
    <aside
      id={COLUMN_ID}
      data-open={open || undefined}
      aria-label={t.headwordColumn}
      // A click keeps the caret in the search field. In a narrow window the column shows for
      // as long as the caret is there, and would be gone before the click landed.
      onMouseDown={(event) => event.preventDefault()}
      className="headword-column row-span-2 flex min-h-0 flex-col border-r border-rule select-none max-narrow:hidden max-narrow:data-open:fixed max-narrow:data-open:top-12 max-narrow:data-open:bottom-0 max-narrow:data-open:left-0 max-narrow:data-open:z-10 max-narrow:data-open:flex max-narrow:data-open:w-[min(280px,84vw)]"
    >
      <div className="mx-lg flex items-end border-b-3 border-double border-rule pt-md pb-1.5">
        <h2 className="min-w-0 flex-1 truncate text-body font-bold">{title}</h2>
        <span className="-my-1 -mr-sm">{action}</span>
      </div>
      <p className="px-lg pt-sm text-note text-text-secondary empty:hidden">{note}</p>
      <ul
        ref={listRef}
        id={LIST_ID}
        role="listbox"
        aria-label={t.headwords}
        onScroll={look}
        style={{ paddingTop: from * ROW, paddingBottom: (items.length - to) * ROW }}
        className={`mt-1.5 min-h-0 flex-1 overflow-y-auto outline-0 ${items.length === 0 ? "hidden" : ""}`}
      >
        {items.slice(from, to).map((item, i) => (
          <Row
            key={item.headword}
            item={item}
            index={from + i}
            of={items.length}
            current={from + i === selected}
            onPick={onPick}
            onForget={onForget}
          />
        ))}
      </ul>
      {items.length === 0 ? <p className="flex-1 px-lg py-3.5 text-text-secondary">{empty}</p> : null}
      <div role="group" aria-label={t.lists} className="flex border-t border-rule">
        {(["suggestions", "history", "wordBook"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={tab === list}
            onClick={() => onList(tab)}
            className="h-9 flex-auto px-1 text-note whitespace-nowrap text-text-secondary hover:bg-shade hover:text-text aria-pressed:text-text aria-pressed:shadow-[inset_0_2px_0_var(--rule)]"
          >
            {t[tab]}
          </button>
        ))}
      </div>
    </aside>
  );
}

function Row({
  item: { headword, count = 0 },
  index,
  of,
  current,
  onPick,
  onForget,
}: {
  item: ColumnItem;
  index: number;
  of: number;
  current: boolean;
  onPick: (index: number) => void;
  onForget?: { label: (headword: string) => string; run: (headword: string) => void };
}) {
  const { t } = useI18n();
  // Who files a headword is worth saying when more than one does.
  const several = count >= 2;
  return (
    <li
      id={optionId(index)}
      role="option"
      aria-selected={current}
      aria-setsize={of}
      aria-posinset={index + 1}
      aria-label={several ? `${headword}, ${t.answered(count)}` : headword}
      data-headword={headword}
      lang={languageOf(headword)}
      onClick={() => onPick(index)}
      className="group flex h-row cursor-default items-center gap-sm pr-lg pl-7.5 font-serif text-index hover:bg-hover aria-selected:bg-shade aria-selected:pl-lg aria-selected:font-bold"
    >
      {current ? <i className="size-1.5 flex-none bg-here" aria-hidden="true" /> : null}
      {/* The headword comes first: a count with no room beside it wraps to a second line, out of sight. */}
      <span className="flex h-row min-w-0 flex-1 flex-wrap gap-x-sm overflow-hidden leading-row">
        <span className="max-w-full truncate">{headword}</span>
        {several ? <small className="ml-auto flex-none font-sans text-hint leading-row font-normal text-text-secondary tabular-nums">{t.suggestionCount(count)}</small> : null}
      </span>
      {onForget ? (
        // For the pointer; from the keyboard Shift+Delete does the same for the current row.
        <span
          title={`${onForget.label(headword)}${current ? ` (${hintOf("forget")})` : ""}`}
          onClick={(event) => {
            event.stopPropagation();
            onForget.run(headword);
          }}
          className="-mr-2 ml-auto grid size-5 flex-none place-items-center rounded-sharp text-text-secondary opacity-0 group-hover:opacity-100 hover:bg-shade hover:text-text group-aria-selected:hover:bg-paper"
        >
          <Icon name="close" />
        </span>
      ) : null}
    </li>
  );
}
