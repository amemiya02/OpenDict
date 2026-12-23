import { act } from "@testing-library/react";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import mainCapability from "../../src-tauri/capabilities/default.json";
import miniCapability from "../../src-tauri/capabilities/mini.json";
import type {
  Appearance,
  AppearanceChange,
  DataDirectory,
  Dictionary,
  Entry,
  HistoryChange,
  Library,
  LibraryChange,
  MiniSettings,
  Suggestion,
  Suggestions,
  Undo,
  WindowChrome,
  WordBooks,
  WordBooksChange,
} from "../lib/ipc";

/**
 * A shell in memory for the interface's tests. It keeps a small Library, Word Books,
 * History and settings, answers every command the way the real one does, and takes the
 * last change to each back. Like the real one it refuses a window the commands that its
 * capability (src-tauri/capabilities) does not name. The real shell's own tests cover the
 * real one; the e2e test runs the two together.
 */

/** A Dictionary of the fake Library: its headwords, with what is particular about their Entries. */
export interface FakeDictionary extends Partial<Omit<Dictionary, "id">> {
  id: string;
  words: Record<string, Partial<Entry>> | string[];
}

export const LEARNER: FakeDictionary = {
  id: "learner",
  title: "Learner's Dictionary",
  size: 38 * 1024 * 1024,
  words: {
    serendipity: { pronunciation: "/ˌserənˈdɪpəti/", sound: "uk/serendipity.mp3" },
    serendipitous: {},
    serene: {},
    serve: {},
    server: {},
  },
};
export const KOKUGO: FakeDictionary = { id: "kokugo", title: "サンプル国語辞典", size: 1.2 * 1024 ** 3, words: ["serve", "serendipity", "さくら", "たべる"] };
export const CIDIAN: FakeDictionary = { id: "cidian", title: "示例词典", size: 900, words: ["serve", "词典"] };

type Command = string;
type Args = Record<string, unknown>;

interface Kept {
  library: Library;
  wordBooks: WordBooks;
  history: string[];
}

export interface FakeShellOptions {
  /** Which window the interface believes it is. */
  window?: "main" | "mini";
  dictionaries?: FakeDictionary[];
  library?: Partial<Library>;
  wordBooks?: WordBooks;
  history?: string[];
  appearance?: Partial<Appearance>;
  mini?: Partial<MiniSettings>;
  chrome?: WindowChrome;
  dataDirectory?: DataDirectory;
  setAside?: string[];
  /** Events whose listeners stand only once the promise is kept; every listener takes a round trip to the shell. */
  deafUntil?: Record<string, Promise<void>>;
  /** Answers for commands of the shell itself or its plugins, before the usual ones. */
  commands?: Record<Command, (args: Args) => unknown>;
}

export type FakeShell = ReturnType<typeof fakeShell>;

/** Commands a window asked for that its capability does not name. The setup fails the test they were asked in. */
export const forbidden: string[] = [];

/** What the shell stamps with a revision: these stores' events, and the commands that answer with one of them. */
const STORES = new Set(["library", "word-books", "history", "appearance"]);
const STAMPED = /^(change_)?(library|word_books|history|appearance)$|^(add|remove)_library_folder$|^rescan_library$|^register_dictionary$/;

/** Whether `capability` lets its window use `command`, the app's own or a plugin's. */
function allows(capability: Set<string>, command: Command): boolean {
  const [, plugin, name] = /^plugin:([\w-]+)\|(\w+)$/.exec(command) ?? [];
  if (!plugin || !name) return capability.has(`allow-${command.replaceAll("_", "-")}`);
  const permission = `${plugin}:allow-${name.replaceAll("_", "-")}`;
  // Tauri's own defaults let a window listen and look, but not act on windows.
  if (plugin === "event") return capability.has("core:default");
  return capability.has(`${plugin}:default`) || capability.has(permission) || capability.has(`core:${permission}`);
}

/** Index order, near enough for tests. */
const inOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function fakeShell(options: FakeShellOptions = {}) {
  const files = options.dictionaries ?? [LEARNER, KOKUGO, CIDIAN];
  const dictionaries = files.map(({ words, ...given }): Dictionary => ({
    title: given.id,
    path: `/library/${given.id}.mdx`,
    entryCount: Object.keys(words).length,
    size: 1,
    enabled: true,
    index: { state: "ready" },
    ...given,
  }));
  const kept: Kept = {
    library: {
      folders: [{ path: "/library", dictionaryCount: dictionaries.length, unreadable: [], problem: null }],
      dictionaries,
      failures: [],
      indexing: null,
      problem: null,
      groups: [],
      currentGroup: null,
      ...options.library,
    },
    wordBooks: structuredClone(options.wordBooks) ?? { books: [], current: null },
    history: [...(options.history ?? [])],
  };
  const before: { [Store in keyof Kept]?: Kept[Store] } = {};
  let appearance: Appearance = { theme: "light", allAsAuthored: false, textSize: 16, zoom: 100, ...options.appearance };
  let mini: MiniSettings = { lookUpSelection: "Control+Alt+KeyD", showMainWindow: null, watchClipboard: false, unavailable: [], problem: null, ...options.mini };
  let directory: DataDirectory = options.dataDirectory ?? { path: "/data", isDefault: true, problem: null };
  const asAuthored = new Map<string, boolean>();
  const onNetwork = new Set<string>();
  /** The latest summons sent, for a Mini Window that was not listening yet. */
  let summons: unknown = null;
  let revision = 0;
  const stamped = <Kept,>(value: Kept, asOf = ++revision) => ({ revision: asOf, value });
  /** Every command sent, with its arguments. */
  const calls: { command: Command; args: Args }[] = [];
  /** What the shell says instead of doing a command. */
  const refusals = new Map<Command, unknown>();
  let pace = () => Promise.resolve();
  const holds: { command: Command; when: (args: Args) => boolean; until: Promise<void> }[] = [];

  const filedIn = (dictionary: Dictionary, headword: string) => {
    const { words } = files.find((file) => file.id === dictionary.id)!;
    return Array.isArray(words) ? (words.includes(headword) ? {} : null) : (words[headword] ?? null);
  };
  function answering(group = kept.library.currentGroup): Dictionary[] {
    const ready = kept.library.dictionaries.filter((dictionary) => dictionary.enabled && dictionary.index.state === "ready");
    const members = kept.library.groups.find((g) => g.id === group)?.dictionaries;
    return members ? members.flatMap((id) => ready.find((dictionary) => dictionary.id === id) ?? []) : ready;
  }
  function index(group?: string | null): Suggestion[] {
    const counts = new Map<string, number>();
    for (const dictionary of answering(group)) {
      const { words } = files.find((file) => file.id === dictionary.id)!;
      for (const word of Array.isArray(words) ? words : Object.keys(words)) counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    return [...counts].map(([headword, count]) => ({ headword, count })).sort((a, b) => inOrder(a.headword, b.headword));
  }
  function matches(query: string, group?: string | null): Suggestion[] {
    const all = index(group);
    if (!/[*?]/.test(query)) return all.filter(({ headword }) => headword.startsWith(query));
    const pattern = new RegExp(`^${query.replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    return all.filter(({ headword }) => pattern.test(headword));
  }
  function suggest(typed: string, limit: number): Suggestions {
    const query = typed.trim();
    const answer = { items: [] as Suggestion[], lemma: null, near: false, miss: false, browse: false };
    if (!query) return { ...answer, items: index().slice(0, limit), browse: true };
    const found = matches(query);
    if (/[*?]/.test(query)) return { ...answer, items: found.slice(0, limit) };
    const base = query === "ran" ? "run" : query.replace(/(ed|ing|s)$/, "");
    const lemma = index().find(({ headword }) => query !== base && (headword === base || headword === `${base}e`));
    const from = lemma ? { from: query, to: lemma.headword } : null;
    if (lemma && found.length === 0) return { ...answer, items: [lemma], lemma: from };
    const after = index().filter(({ headword }) => inOrder(headword, query) > 0 && !headword.startsWith(query));
    if (found.length > 0) {
      const items = [...found, ...after].filter((item) => item.headword !== lemma?.headword);
      if (lemma) items.splice(items[0]?.headword === query ? 1 : 0, 0, lemma);
      return { ...answer, items: items.slice(0, limit), lemma: from };
    }
    const near = index().filter(({ headword }) => query.length > 3 && headword.length === query.length && [...headword].sort().join("") === [...query].sort().join(""));
    if (near.length > 0) return { ...answer, items: near, near: true };
    return { ...answer, items: after.slice(0, limit), miss: true };
  }

  function changeLibrary(change: LibraryChange): Library {
    const library = structuredClone(kept.library);
    const group = "group" in change ? library.groups.find((g) => g.id === change.group) : undefined;
    switch (change.kind) {
      case "enable":
        for (const dictionary of library.dictionaries) if (change.ids.includes(dictionary.id)) dictionary.enabled = change.enabled;
        break;
      case "place": {
        const ids = group ? group.dictionaries : library.dictionaries.map((dictionary) => dictionary.id);
        const rest = ids.filter((id) => id !== change.id);
        rest.splice(change.before === null ? rest.length : rest.indexOf(change.before), 0, change.id);
        if (group) group.dictionaries = rest;
        else library.dictionaries.sort((a, b) => rest.indexOf(a.id) - rest.indexOf(b.id));
        break;
      }
      case "createGroup":
        library.groups.push({ id: `group-${library.groups.length + 1}`, name: change.name, dictionaries: [] });
        break;
      case "renameGroup":
        library.groups.find((g) => g.id === change.id)!.name = change.name;
        break;
      case "deleteGroup":
        library.groups = library.groups.filter((g) => g.id !== change.id);
        if (library.currentGroup === change.id) library.currentGroup = null;
        break;
      case "setInGroup":
        group!.dictionaries = group!.dictionaries.filter((id) => !change.ids.includes(id));
        if (change.member) group!.dictionaries.push(...change.ids);
        break;
      case "setCurrentGroup":
        library.currentGroup = change.group;
    }
    return library;
  }
  function changeWordBooks(change: WordBooksChange): WordBooks {
    const books = structuredClone(kept.wordBooks);
    const book = books.books.find((b) => b.id === ("id" in change ? change.id : books.current));
    switch (change.kind) {
      case "save": {
        const { headword, dictionaryId, dictionaryTitle } = change;
        const word = { headword, dictionaryId, dictionaryTitle, note: null, added: 0 };
        if (!book) return { books: [{ id: 1, name: change.newBookName, words: [word] }], current: 1 };
        if (!book.words.some((saved) => saved.headword === headword)) book.words = [word, ...book.words];
        break;
      }
      case "create": {
        const id = 1 + Math.max(0, ...books.books.map((b) => b.id));
        return { books: [...books.books, { id, name: change.name, words: [] }], current: id };
      }
      case "rename":
        book!.name = change.name;
        break;
      case "delete":
        books.books = books.books.filter((b) => b !== book);
        if (books.current === change.id) books.current = books.books[0]?.id ?? null;
        break;
      case "choose":
        books.current = change.id;
        break;
      case "remove":
        book!.words = book!.words.filter((word) => word.headword !== change.headword);
        break;
      case "setNote":
        book!.words.find((word) => word.headword === change.headword)!.note = change.note || null;
    }
    return books;
  }
  function changeHistory(change: HistoryChange): string[] {
    if (change.kind === "clear") return [];
    const rest = kept.history.filter((word) => word !== change.headword);
    return change.kind === "record" ? [change.headword, ...rest] : rest;
  }
  /** Makes a change, or takes the last one back. */
  function make<Store extends keyof Kept, Change extends { kind: string }>(store: Store, change: Change | Undo, apply: (change: Change) => Kept[Store]): Kept[Store] {
    const now = kept[store];
    if (change.kind === "undo") {
      if (before[store] === undefined) throw "nothing to undo";
      kept[store] = before[store];
      delete before[store];
    } else {
      kept[store] = apply(change as Change);
      before[store] = now as (typeof before)[Store];
    }
    return kept[store];
  }

  const commands: Record<Command, (args: Args) => unknown> = {
    window_chrome: () => options.chrome ?? { platform: "windows", material: null },
    set_aside: () => options.setAside ?? [],
    library: () => kept.library,
    change_library: ({ change }) => make("library", change as LibraryChange | Undo, changeLibrary),
    choose_folder: () => null,
    add_library_folder: ({ path }) => (kept.library = { ...kept.library, folders: [...kept.library.folders, { path: path as string, dictionaryCount: 0, unreadable: [], problem: null }] }),
    rescan_library: () => kept.library,
    remove_library_folder: ({ path }) => (kept.library = { ...kept.library, folders: kept.library.folders.filter((folder) => folder.path !== path) }),
    index_library: () => undefined,
    cancel_indexing: () => undefined,
    word_books: () => kept.wordBooks,
    change_word_books: ({ change }) => make("wordBooks", change as WordBooksChange | Undo, changeWordBooks),
    export_word_book: ({ format }) => `/exports/Word Book.${format as string}`,
    history: () => kept.history,
    change_history: ({ change }) => make("history", change as HistoryChange | Undo, changeHistory),
    appearance: () => appearance,
    change_appearance: ({ change }) => (appearance = { ...appearance, ...(change as AppearanceChange) }),
    set_allow_network: ({ dictionaryId, allow }) => void (allow ? onNetwork.add(dictionaryId as string) : onNetwork.delete(dictionaryId as string)),
    set_as_authored: (args) => void asAuthored.set(args.dictionaryId as string, args.asAuthored as boolean),
    mini_settings: () => mini,
    set_shortcut: ({ role, accelerator }) => (mini = { ...mini, [role as string]: accelerator, unavailable: mini.unavailable.filter((r) => r !== role) }),
    set_watch_clipboard: ({ on }) => (mini = { ...mini, watchClipboard: on as boolean }),
    mini_summons: () => summons,
    close_mini: () => undefined,
    open_in_main: () => undefined,
    data_directory: () => directory,
    move_data_directory: ({ path }) => (directory = { path: path as string, isDefault: false, problem: null }),
    use_data_directory: ({ path }) => (directory = { path: path as string, isDefault: false, problem: null }),
    quit: () => undefined,
    "plugin:updater|check": () => null,
    suggest: ({ query, limit }) => suggest(query as string, limit as number),
    suggest_after: ({ query, headword, limit }) => {
      const typed = (query as string).trim();
      const all = /[*?]/.test(typed) ? matches(typed) : index();
      return all.filter((item) => inOrder(item.headword, headword as string) > 0).slice(0, limit as number);
    },
    elsewhere: ({ query }) => {
      const other = [...kept.library.groups.map((g) => g.id), null].filter((group) => group !== kept.library.currentGroup);
      for (const group of other) {
        const [first] = matches((query as string).trim(), group);
        if (first) return { group, headword: first.headword };
      }
      return null;
    },
    look_up: ({ headword }) => ({
      entries: answering().flatMap((dictionary): Entry[] => {
        const particular = filedIn(dictionary, headword as string);
        if (!particular) return [];
        const src = `http://odentry.localhost/${dictionary.id}/?headword=${encodeURIComponent(headword as string)}`;
        return [
          {
            dictionaryId: dictionary.id,
            dictionaryTitle: dictionary.title,
            src,
            sound: null,
            pronunciation: null,
            allowNetwork: onNetwork.has(dictionary.id),
            asAuthored: asAuthored.get(dictionary.id) ?? appearance.allAsAuthored,
            ...particular,
          },
        ];
      }),
      failures: [],
    }),
    ...options.commands,
  };

  const window = options.window ?? "main";
  const allowed = new Set((window === "main" ? mainCapability : miniCapability).permissions.filter((permission) => typeof permission === "string"));
  mockWindows(window, window === "main" ? "mini" : "main");
  mockIPC(
    async (command, payload) => {
      const args = (payload ?? {}) as Args;
      calls.push({ command, args });
      await pace();
      for (const hold of holds) if (hold.command === command && hold.when(args)) await hold.until;
      if (refusals.has(command)) throw refusals.get(command);
      if (!allows(allowed, command)) {
        const problem = `${command} not allowed on window "${window}"`;
        forbidden.push(problem);
        throw problem;
      }
      if (command.startsWith("plugin:") && !(command in commands)) return null;
      if (!(command in commands)) throw new Error(`no such command: ${command}`);
      // A slow answer is as of when it was asked for.
      const asOf = STAMPED.test(command) ? ++revision : null;
      const answer = structuredClone(await commands[command]!(args));
      return asOf === null ? answer : stamped(answer, asOf);
    },
    { shouldMockEvents: true },
  );
  const internals = (globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (command: Command, args?: Args) => Promise<unknown> } }).__TAURI_INTERNALS__;
  const answer = internals.invoke;
  internals.invoke = async (command, args) => {
    if (command === "plugin:event|listen") await (options.deafUntil?.[args!.event as string] ?? new Promise((resolve) => setTimeout(resolve, 0)));
    return answer(command, args);
  };

  return {
    kept,
    calls,
    get appearance() {
      return appearance;
    },
    /** The arguments every `command` was sent with. */
    sent: (command: Command) => calls.filter((call) => call.command === command).map((call) => call.args),
    /** The changes asked of a store ("library", "word_books", "history"). */
    changes: (store: string) => calls.filter((call) => call.command === `change_${store}`).map((call) => call.args.change),
    /** From now on `command` fails with `reason`; undefined lets it work again. */
    refuse: (command: Command, reason?: unknown) => (reason === undefined ? refusals.delete(command) : refusals.set(command, reason)),
    /** From now on every command waits for a promise that `wait` makes before it is done. */
    slow: (wait: () => Promise<void>) => void (pace = wait),
    /** Keeps back the answers to `command` (where `when` holds for its arguments) until released. */
    hold(command: Command, when: (args: Args) => boolean = () => true) {
      let release = () => {};
      const hold = { command, when, until: new Promise<void>((resolve) => (release = resolve)) };
      holds.push(hold);
      return () => {
        holds.splice(holds.indexOf(hold), 1);
        return act(async () => {
          release();
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
      };
    },
    /** Stamps what a store holds as the shell does, for an event sent later (or too late). */
    stamped,
    /** Sends an event, as the shell or the other window would. */
    emit: (event: string, payload?: unknown) => {
      if (event === "mini-summoned") summons = payload;
      const bare = STORES.has(event) && !(typeof payload === "object" && payload !== null && "revision" in payload);
      return act(() => emit(event, bare ? stamped(payload) : payload));
    },
  };
}
