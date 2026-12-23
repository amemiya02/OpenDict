import { useEffect, useState, useSyncExternalStore } from "react";
import { lookUp, suggest, suggestAfter, type Answers, type Entry, type Suggestion, type Suggestions } from "./ipc";
import { quietly } from "./quietly";
import { canStep, emptyTrail, here, step, visit, type Trail } from "./trail";

/** How many headwords the column asks for at a time. */
export const PAGE_SIZE = 100;

/** The suggestions in the headword column, and which of them is current. */
export interface Column extends Suggestions {
  /** Index of the current suggestion, or -1 when none is. */
  selected: number;
  /** There is nothing to load after the last item. */
  exhausted: boolean;
  /** The query the items answer. */
  query: string;
}

export interface FoundPage extends Answers {
  kind: "found";
  /**
   * The same for as long as the page is about the same headword, whichever Dictionaries
   * answer, and in the same order: a frame moved in the document would load again.
   */
  id: number;
  headword: string;
}

export type Page =
  | { kind: "blank" }
  | FoundPage
  /** Nothing found for `query`; `next` are the headwords after where it would stand. */
  | { kind: "missing"; query: string; next: Suggestion[]; failures: Answers["failures"] }
  | { kind: "failed"; reason: string };

export interface LookupState {
  /** The text in the search field. */
  text: string;
  column: Column;
  page: Page;
  /** The word the page is about, or will be as soon as it is read. */
  word: string | null;
  /** The words visited in this window, for Back and Forward. */
  trail: Trail;
  /** The page shows something else than the word the trail stands at: a preview, a miss. Back returns to it. */
  away: boolean;
}

const START: LookupState = {
  text: "",
  column: { items: [], lemma: null, near: false, miss: false, browse: true, selected: -1, exhausted: true, query: "" },
  page: { kind: "blank" },
  word: null,
  trail: emptyTrail,
  away: false,
};

/** A word whose Entries are being read. */
interface Reading {
  headword: string;
  /** The reader chose it. */
  commit?: boolean;
  /** It was only the first match for the query, which decides anew should no Dictionary have it any more. */
  offered?: boolean;
}

/** The page something put on its way, if it did. */
type Shown = { page: Promise<unknown> } | undefined;

/** Whether the Dictionaries that are on both pages stand in the same order there. */
function inPlace(before: Entry[], after: Entry[]) {
  const shared = (one: Entry[], other: Entry[]) => one.map((entry) => entry.dictionaryId).filter((id) => other.some((entry) => entry.dictionaryId === id));
  return shared(before, after).join() === shared(after, before).join();
}

/**
 * Looking words up in one window: what is typed, the suggestions for it, the page, and the
 * words visited. The main window and the Mini Window each have one.
 *
 * Typing and moving through the suggestions only preview a word. Choosing one (Enter, a
 * click, a followed link) commits it: it joins the visited words and whoever was
 * told (`tell`) hears of it once it was found.
 *
 * Every answer takes time, and the reader does not wait. Two rules keep the window true to
 * the reader's latest action whatever order the answers come in: the page belongs to the
 * latest turn, the column to the latest query; an answer to an earlier one is dropped.
 * Asking again because the Dictionaries changed is no action of the reader's: it repeats
 * what they asked for last, whether that is on the page, missing or still on its way.
 *
 * Some actions go from where the reader is: a step through the suggestions, Enter, Back.
 * What they go from may be on its way too, so these stand in line, each after the one
 * before it, until it is there; a reader faster than the answers gets what a slow one
 * does. The others (typing, a click, a link) start afresh and send the line home.
 */
export class Lookup {
  #state = START;
  #onCommitted: (headword: string) => void = () => {};
  #listeners = new Set<() => void>();
  /** Counts what the reader does afresh. */
  #acts = 0;
  /** The last in line of what goes from where the reader is: there once it has gone. */
  #line: Promise<unknown> = Promise.resolve();
  /** The latest action that decides the page. */
  #turn = 0;
  /** The turn whose page is on show. */
  #shown = 0;
  /** The word of the latest turn while its Entries are being read. */
  #reading: Reading | null = null;
  /** The latest query for the column: which it is, what it asks for, and the answer once there. */
  #query = 0;
  #sought = "";
  #asked: Promise<unknown> = Promise.resolve();
  /** The query the column answers. */
  #answered = 0;
  /** The Lookup being committed, if one is under way. */
  #committing: Promise<unknown> = Promise.resolve();
  #loading: Promise<void> | null = null;
  #pages = 0;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  get = () => this.#state;

  /** Who hears of a word once it was chosen and found. */
  tell(onCommitted: (headword: string) => void) {
    this.#onCommitted = onCommitted;
  }

  #set(change: Partial<LookupState>) {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** The reader starts afresh: what stands in line gives way, and nothing waits for it any more. */
  #afresh() {
    this.#acts++;
    this.#line = Promise.resolve();
  }

  /** The text changed, but is not the reader's query yet (an IME is composing). */
  type(text: string) {
    this.#afresh();
    this.#set({ text });
  }

  /** The reader's query: new suggestions, and the first match on the page at once. */
  ask(text: string) {
    this.type(text);
    return this.#ask(text);
  }

  async #ask(query: string, keep = false): Promise<void> {
    const turn = ++this.#turn;
    this.#reading = null;
    this.#committing = Promise.resolve(); // overtaken
    try {
      const filled = this.#fill(query, keep);
      this.#asked = quietly(filled, "the page says it");
      const column = await filled;
      if (!column || turn !== this.#turn) return;
      const first = column.items[column.selected];
      if (first) await this.#show({ headword: first.headword });
      else if (!query.trim()) this.#turnTo({ kind: "blank" }, null);
      else this.#turnTo({ kind: "missing", query: query.trim(), next: column.miss ? column.items : [], failures: [] }, query.trim());
    } catch (problem) {
      if (turn === this.#turn) this.#turnTo({ kind: "failed", reason: String(problem) }, query.trim());
    }
  }

  /**
   * Fills the column with the suggestions for `query`; null when a later query overtook it.
   * With `keep` the reader does not lose their place in it: it has as many rows as it had,
   * and the word on the page stays current if it is still in one of them.
   */
  async #fill(query: string, keep = false): Promise<Column | null> {
    const ticket = ++this.#query;
    this.#sought = query;
    const rows = keep ? Math.max(PAGE_SIZE, this.#state.column.items.length) : PAGE_SIZE;
    const answer = await suggest(query, rows);
    if (ticket !== this.#query) return null;
    const { items } = answer;
    // Browsing the index or looking at a miss, nothing is current until the reader picks.
    const first = answer.browse || answer.miss || items.length === 0 ? -1 : 0;
    // A word that is no longer in the column leaves none current: Enter must not choose another.
    const selected = keep ? items.findIndex((item) => item.headword === this.#state.word) : first;
    // Close spellings are a short list of their own; anything else may continue.
    const column = { ...answer, selected, exhausted: answer.near || items.length < rows, query };
    this.#answered = ticket;
    this.#loading = null;
    this.#set({ column });
    return column;
  }

  /** Does something that goes from where the reader is, in its turn: see above. `go` says what it puts on the page. */
  async #inLine(go: () => Promise<Shown> | Shown) {
    const acts = this.#acts;
    const gone = this.#line.then(() => this.#settled(() => (acts === this.#acts ? go() : undefined)));
    this.#line = gone;
    await (await gone)?.page;
  }

  /** Does `next` once the column and the word chosen last are there, however often they are asked for anew meanwhile. */
  async #settled<Result>(next: () => Result) {
    let asked, committing;
    do {
      await (asked = this.#asked);
      await (committing = this.#committing);
    } while (asked !== this.#asked || committing !== this.#committing);
    return next(); // right away: awaited from outside, they could be asked for again in between
  }

  /** Loads the suggestions that follow the last one in the column. */
  more(): Promise<void> {
    const { column } = this.#state;
    const last = column.items.at(-1);
    if (column.exhausted || !last) return Promise.resolve();
    if (this.#loading) return this.#loading;
    const ticket = this.#answered;
    const loading = quietly(suggestAfter(column.query, last.headword, PAGE_SIZE), "reaching the end again asks again").then((more) => {
      if (this.#loading === loading) this.#loading = null;
      if (!more || ticket !== this.#answered) return;
      const now = this.#state.column;
      // What was put first (the spelling typed, a base form) does not come again in its own place.
      const offered = new Set(now.items.map((item) => item.headword));
      const items = [...now.items, ...more.filter((item) => !offered.has(item.headword))];
      this.#set({ column: { ...now, items, exhausted: more.length < PAGE_SIZE } });
    });
    this.#loading = loading;
    return loading;
  }

  /** Moves the current suggestion by `by` rows, previewing it. */
  move(by: number) {
    return this.#inLine(async () => {
      const acts = this.#acts;
      const next = ({ items, selected }: Column) => (selected < 0 ? (by > 0 ? 0 : items.length - 1) : selected + by);
      let { column } = this.#state;
      while (next(column) >= column.items.length && !column.exhausted) {
        await this.more();
        const now = await this.#settled(() => this.#state.column);
        if (acts !== this.#acts) return;
        if (now === column) break; // no more could be loaded
        column = now;
      }
      if (column.items.length === 0) return;
      const at = Math.max(0, Math.min(next(column), column.items.length - 1));
      this.#set({ column: { ...column, selected: at } });
      return { page: this.#show({ headword: column.items[at]!.headword }) };
    });
  }

  /** Puts a word on the page without committing it. */
  preview(headword: string) {
    this.#afresh();
    this.#committing = Promise.resolve(); // overtaken
    return this.#show({ headword });
  }

  /** The reader chose the suggestion in row `index`. */
  async pick(index: number) {
    const { column } = this.#state;
    const item = column.items[index];
    if (!item) return;
    this.#afresh();
    this.#set({ column: { ...column, selected: index } });
    await this.#commit(item.headword);
  }

  /** Enter: chooses the suggestion that is current for what is typed, or else what is typed. */
  enter() {
    return this.#inLine(() => {
      const { column, text } = this.#state;
      const current = this.#answered === this.#query ? column.items[column.selected] : undefined;
      const headword = current?.headword ?? text.trim();
      return headword ? { page: this.#commit(headword) } : undefined;
    });
  }

  /** The reader chose a word from somewhere other than the column: a link, History, the other window. */
  follow(headword: string) {
    this.#afresh();
    this.#asked = quietly(this.#fill(headword), "the page says it");
    return this.#commit(headword);
  }

  #commit(headword: string): Promise<unknown> {
    this.#set({ text: headword });
    return (this.#committing = this.#show({ headword, commit: true }));
  }

  /**
   * Back (-1) or Forward (1) through the words visited. Retracing is not a new Lookup. A
   * Lookup under way counts as visited: Back right after Enter goes to the word before it.
   * From a page that is no visited word (a preview, a miss) Back returns to the last one.
   */
  go(by: -1 | 1) {
    return this.#inLine(() => {
      const { trail: before } = this.#state;
      const away = this.#reading ? this.#reading.headword !== here(before) : this.#state.away;
      const trail = away && by === -1 ? before : step(before, by);
      const word = trail ? here(trail) : undefined;
      if (!trail || word === undefined) return;
      this.#set({ trail, away: false, text: word });
      this.#asked = quietly(this.#fill(word), "the page says it");
      return { page: this.#show({ headword: word }) };
    });
  }

  /** Reads the Entries of the latest word again: how one of their Dictionaries shows them changed. */
  async reread(offered = false) {
    const { word } = this.#state;
    // Without a word yet, a query is still to be answered, and reads them anew anyway.
    const latest: Reading | null = this.#reading ?? (this.#shown === this.#turn && word !== null ? { headword: word } : null);
    if (!latest) return;
    const shown = this.#show({ ...latest, offered: offered || latest.offered });
    if (latest.commit) this.#committing = shown;
    await shown;
  }

  /** Asks everything again: the Dictionaries that answer changed. */
  async again() {
    const { page, word, trail, column } = this.#state;
    const query = this.#sought;
    // A word the reader went to stays theirs, found or not. Otherwise the query decides.
    const theirs = this.#shown === this.#turn && (page.kind === "found" || (word !== null && word !== query.trim()));
    if (!this.#reading && !theirs) return this.#ask(query, page.kind === "blank" && !query.trim());
    // The first match, which the reader did not go to, gives way to another once it is gone.
    const offered = !this.#reading?.commit && here(trail) !== word && (this.#reading?.offered || word === column.items[0]?.headword);
    const filled = quietly(this.#fill(query, true), "the page says it");
    const both = Promise.all([filled, this.reread(offered)]);
    // Which match is current is known only once it is clear that the one offered is still there.
    this.#asked = offered ? both : filled;
    await both;
  }

  async #show(reading: Reading) {
    const { headword, commit = false, offered = false } = reading;
    const turn = ++this.#turn;
    this.#reading = reading;
    this.#set({ word: headword });
    let page: Page;
    try {
      const answers = await lookUp(headword);
      const { page: before, column } = this.#state;
      page =
        answers.entries.length > 0
          ? { kind: "found", id: before.kind === "found" && before.headword === headword && inPlace(before.entries, answers.entries) ? before.id : ++this.#pages, headword, ...answers }
          : { kind: "missing", query: headword, next: column.miss && column.query.trim() === headword ? column.items : [], failures: answers.failures };
    } catch (problem) {
      page = { kind: "failed", reason: String(problem) };
    }
    if (turn !== this.#turn) return;
    if (page.kind === "missing" && offered) return this.#ask(this.#sought);
    this.#reading = null;
    const committed = commit && page.kind === "found";
    this.#turnTo(page, headword, committed ? visit(this.#state.trail, headword) : this.#state.trail);
    if (committed) this.#onCommitted(headword);
  }

  /** Puts `page`, which is about `word`, on show. */
  #turnTo(page: Page, word: string | null, trail = this.#state.trail) {
    this.#shown = this.#turn;
    this.#set({ page, word, trail, away: here(trail) !== undefined && here(trail) !== word });
  }
}

/** The window's Lookup and its state as of this render. */
export function useLookup(onCommitted: (headword: string) => void) {
  const [lookup] = useState(() => new Lookup());
  const state = useSyncExternalStore(lookup.subscribe, lookup.get);
  useEffect(() => {
    lookup.tell(onCommitted);
  });
  return { lookup, ...state, canGoBack: state.away || canStep(state.trail, -1), canGoForward: canStep(state.trail, 1) };
}
