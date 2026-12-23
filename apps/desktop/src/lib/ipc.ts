/**
 * Everything the interface asks of the shell. Nothing else in the interface calls it (the
 * linter sees to that). The shapes mirror apps/desktop/src-tauri/src/ipc.rs.
 */

import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { quietly } from "./quietly";

export interface Entry {
  /** The key of the Dictionary this Entry came from. */
  dictionaryId: string;
  /** The Dictionary's title, from its header. */
  dictionaryTitle: string;
  /** The Entry document's URL on the Entry scheme. Its HTML never passes through the interface. */
  src: string;
  /** Whether the reader allowed this Dictionary network access. */
  allowNetwork: boolean;
  /** The first audio the Entry offers (the path of its first `sound://` link), for Pronounce. */
  sound: string | null;
  /** How the headword is said, as this Entry gives it, if it shows that plainly (plain text). */
  pronunciation: string | null;
  /** In the dark theme, whether the Entry keeps its Dictionary's own white page rather than being recoloured. */
  asAuthored: boolean;
}

/** What the Dictionaries say about a headword. */
export interface Answers {
  entries: Entry[];
  /** The Dictionaries that could not be read. */
  failures: { dictionaryTitle: string; reason: string }[];
}

export type Theme = "system" | "light" | "dark";

/** The interface languages there are catalogues for. */
export type Language = "zh-CN" | "en" | "ja";

/** How the page reads; the shell keeps it in the reader's preferences, within limits of its own. */
export interface Appearance {
  theme: Theme;
  /** In the dark theme, every Dictionary shows as authored unless the reader chose otherwise for it. */
  allAsAuthored: boolean;
  /** The base text size of Entries, in CSS pixels: the size of text a Dictionary does not size itself. */
  textSize: number;
  /** Page zoom, in percent. */
  zoom: number;
  /** The interface language the reader chose; without one, the system's. */
  language?: Language | null;
}

/** A change to one part of the appearance; the others stay as they are, whichever window changed them last. */
export type AppearanceChange = { theme: Theme } | { allAsAuthored: boolean } | { textSize: number } | { zoom: number } | { language: Language | null };

/** One headword in the headword column. */
export interface Suggestion {
  headword: string;
  /** How many enabled Dictionaries file the headword. */
  count: number;
}

/** What the headword column offers for a query (the shape settled by design/prototype/core.js). */
export interface Suggestions {
  /** In index order: the matches, then the headwords that follow them. */
  items: Suggestion[];
  /** The query was an inflected form of `to`. */
  lemma: { from: string; to: string } | null;
  /** No exact or prefix match; the items are close spellings. */
  near: boolean;
  /** Nothing matched; the items are the headwords after where the query would stand. */
  miss: boolean;
  /** The query was empty; the items are the headword index from its start. */
  browse: boolean;
}

export interface LibraryFolder {
  path: string;
  dictionaryCount: number;
  /** Its subfolders that could not be read. */
  unreadable: string[];
  /** Why the folder could not be read, if it could not. */
  problem: string | null;
}

export interface Dictionary {
  /** Stays the same across rescans and restarts. */
  id: string;
  title: string;
  path: string;
  entryCount: number;
  /** Bytes, all of the Dictionary's files together. */
  size: number;
  enabled: boolean;
  /** Whether its index is built; only an indexed Dictionary answers Lookups. */
  index: IndexState;
}

export type IndexState = { state: "ready" } | { state: "pending" } | { state: "failed"; detail: string };

/** The Dictionary being indexed right now. */
export interface Indexing {
  dictionaryId: string;
  title: string;
  /** Headwords read so far, out of `total`. */
  done: number;
  total: number;
  /** Dictionaries waiting after this one. */
  waiting: number;
}

export type FailureReason =
  | { kind: "unreadable"; detail: string }
  | { kind: "notADictionary" }
  | { kind: "unsupportedVersion"; detail: string }
  | { kind: "damaged" }
  | { kind: "needsRegistrationCode" }
  /** A registration code was kept for it, but no longer unlocks it. */
  | { kind: "wrongRegistrationCode" }
  | { kind: "unsupported"; detail: string };

/** Why a registration code was not accepted. */
export type RegisterError =
  | { kind: "wrongCode" }
  | { kind: "codeNeeded" }
  | { kind: "failed"; detail: string };

export interface OpenFailure {
  path: string;
  reason: FailureReason;
}

export interface Library {
  folders: LibraryFolder[];
  /** Every Dictionary, enabled or not, in Library order. */
  dictionaries: Dictionary[];
  failures: OpenFailure[];
  /** The Dictionary being indexed right now, if any. */
  indexing: Indexing | null;
  /** Why the Library could not be loaded at all, if it could not. */
  problem: string | null;
  /** The reader's Groups, in the order they were created. */
  groups: Group[];
  /** The key of the Group Lookups run against; null for the whole Library. */
  currentGroup: string | null;
}

/** A named, ordered subset of the Library. */
export interface Group {
  /** Stays the same when the Group is renamed. */
  id: string;
  name: string;
  /** Keys of its Dictionaries, in Group order. */
  dictionaries: string[];
}

/** Another Group (null: the whole Library) that has a word the Current Group lacks. */
export interface Elsewhere {
  group: string | null;
  /** The headword it offers for what the reader typed. */
  headword: string;
}

/** A Headword saved in a Word Book. */
export interface SavedWord {
  headword: string;
  /** The Dictionary the reader was reading when they saved it. */
  dictionaryId: string;
  dictionaryTitle: string;
  /** A note or example sentence. */
  note: string | null;
  /** When it was saved, in milliseconds since 1970 (UTC). */
  added: number;
}

export interface WordBook {
  /** Stays the same whatever the Word Book is renamed to. */
  id: number;
  name: string;
  /** Newest first. */
  words: SavedWord[];
}

export interface WordBooks {
  /** In the order they were made. */
  books: WordBook[];
  /** The Word Book Ctrl/⌘ + D saves into, or null while there are none. */
  current: number | null;
}

/**
 * What the shell keeps, as it was at one moment. Answers and events do not always arrive
 * in order: of two, the one with the higher revision is the later.
 */
export interface Stamped<Kept> {
  revision: number;
  value: Kept;
}

/**
 * Something the shell keeps for the reader: how to read it, how to change it (each change
 * answers with it as it now is), and the event that says it changed.
 */
export interface Store<Kept, Change> {
  /** The event's name, which also names the store. */
  name: string;
  load: () => Promise<Stamped<Kept>>;
  change: (change: Change) => Promise<Stamped<Kept>>;
  /** Whether another window may change it. */
  shared: boolean;
}

/** The event that says that all of it is read from another place now. */
export const DATA_REPLACED = "data-replaced";

/** The event that says that another window changed how a Dictionary's Entries show, or whether they may use the network. */
export const ENTRIES_CHANGED = "entries-changed";

/** Takes the last change to a store back. */
export interface Undo {
  kind: "undo";
}

export type LibraryChange =
  | { kind: "enable"; ids: string[]; enabled: boolean }
  /** Moves a Dictionary to just before another (null: to the end), in a Group's order or (null) the Library's. */
  | { kind: "place"; group: string | null; id: string; before: string | null }
  | { kind: "createGroup"; name: string }
  | { kind: "renameGroup"; id: string; name: string }
  | { kind: "deleteGroup"; id: string }
  | { kind: "setInGroup"; group: string; ids: string[]; member: boolean }
  | { kind: "setCurrentGroup"; group: string | null };

/** The shell also says how far indexing is with this store's event. */
export const libraryStore: Store<Library, LibraryChange | Undo> = {
  name: "library",
  load: () => invoke("library"),
  change: (change) => invoke("change_library", { change }),
  shared: false,
};

export type WordBooksChange =
  /** Saves the word to the chosen Word Book, unless it is there; `newBookName` names the very first Word Book. */
  | { kind: "save"; headword: string; dictionaryId: string; dictionaryTitle: string; newBookName: string }
  | { kind: "create"; name: string }
  | { kind: "rename"; id: number; name: string }
  | { kind: "delete"; id: number }
  /** Makes the Word Book the one new words go into. */
  | { kind: "choose"; id: number }
  | { kind: "remove"; id: number; headword: string }
  | { kind: "setNote"; id: number; headword: string; note: string };

export const wordBooksStore: Store<WordBooks, WordBooksChange | Undo> = {
  name: "word-books",
  load: () => invoke("word_books"),
  change: (change) => invoke("change_word_books", { change }),
  shared: true,
};

export type HistoryChange =
  /** A committed Lookup (Enter, a click, a followed link). */
  { kind: "record"; headword: string } | { kind: "forget"; headword: string } | { kind: "clear" };

/** The headwords of committed Lookups, newest first. */
export const historyStore: Store<string[], HistoryChange | Undo> = {
  name: "history",
  load: () => invoke("history"),
  change: (change) => invoke("change_history", { change }),
  shared: true,
};

/** How the page reads. Saving it also gives the windows their theme and zoom. */
export const appearanceStore: Store<Appearance, AppearanceChange> = {
  name: "appearance",
  load: () => invoke("appearance"),
  change: (change) => invoke("change_appearance", { change }),
  shared: true,
};

/**
 * Calls `hear` with what each `event` sent to this window carries; returns how to stop.
 * What the events tell the changes of is loaded in `listening`, which runs once the
 * listener stands: loaded any sooner, a change made in between would never be heard of.
 */
export function on<News>(event: string, hear: (news: News) => void, listening?: () => void): () => void {
  let stopped = false;
  // The window's own listener: the shell tells the other windows only (see tell_the_others).
  const stop = getCurrentWebviewWindow().listen<News>(event, ({ payload }) => hear(payload));
  const start = () => {
    if (!stopped) listening?.();
  };
  void stop.then(start, start);
  return () => {
    stopped = true;
    void quietly(
      stop.then((stop) => stop()),
      "there is nothing to stop",
    );
  };
}

/** The window's native chrome, as the shell built it (apps/desktop/src-tauri/src/window.rs). */
export interface WindowChrome {
  platform: "windows" | "macos" | "linux";
  /** The system material behind the window (Mica, macOS vibrancy), if one took. */
  material: "mica" | "vibrancy" | null;
}

export function windowChrome(): Promise<WindowChrome> {
  return invoke("window_chrome");
}

export function lookUp(headword: string): Promise<Answers> {
  return invoke("look_up", { headword });
}

export function suggest(query: string, limit: number): Promise<Suggestions> {
  return invoke("suggest", { query, limit });
}

/**
 * The headword column for `query` continued: up to `limit` more suggestions after
 * `headword`. A pattern's column continues with its matches, any other through the index.
 */
export function suggestAfter(query: string, headword: string, limit: number): Promise<Suggestion[]> {
  return invoke("suggest_after", { query, headword, limit });
}

/** Another Group that has `query` when the Current Group does not, or null. */
export function elsewhere(query: string): Promise<Elsewhere | null> {
  return invoke("elsewhere", { query });
}

/** Asks the reader for a folder with the system dialog; null when they cancel. */
export function chooseFolder(): Promise<string | null> {
  return invoke("choose_folder");
}

export function addLibraryFolder(path: string): Promise<Stamped<Library>> {
  return invoke("add_library_folder", { path });
}

export function removeLibraryFolder(path: string): Promise<Stamped<Library>> {
  return invoke("remove_library_folder", { path });
}

export function rescanLibrary(): Promise<Stamped<Library>> {
  return invoke("rescan_library");
}

/** Indexes the Dictionaries still waiting for their index. */
export function indexLibrary(): Promise<void> {
  return invoke("index_library");
}

/** Stops indexing; Dictionaries not yet indexed wait until indexing starts again. */
export function cancelIndexing(): Promise<void> {
  return invoke("cancel_indexing");
}

/** An error the shell sent as one of `kinds`; anything else counts as "failed". */
function typed<E extends { kind: string }>(error: unknown, kinds: readonly E["kind"][]): E | { kind: "failed"; detail: string } {
  const kind = typeof error === "object" && error !== null ? (error as Partial<E>).kind : undefined;
  return kind !== undefined && kinds.includes(kind) ? (error as E) : { kind: "failed", detail: String(error) };
}

/**
 * Unlocks a Dictionary that needs a registration code. `code` may be empty when the
 * Dictionary carries its own. Rejects with a RegisterError when they do not unlock it.
 */
export function registerDictionary(path: string, email: string, code: string): Promise<Stamped<Library>> {
  return invoke<Stamped<Library>>("register_dictionary", { path, email, code }).catch((error: unknown) => {
    throw typed<RegisterError>(error, ["wrongCode", "codeNeeded", "failed"]);
  });
}

export function setAllowNetwork(dictionaryId: string, allow: boolean): Promise<void> {
  return invoke("set_allow_network", { dictionaryId, allow });
}

export function setAsAuthored(dictionaryId: string, asAuthored: boolean): Promise<void> {
  return invoke("set_as_authored", { dictionaryId, asAuthored });
}

/** The kinds of file a Word Book can be exported to. */
export const EXPORT_FORMATS = ["csv", "tsv"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Asks where to save with the system dialog and exports there; resolves to the file, or null when cancelled. */
export function exportWordBook(id: number, format: ExportFormat): Promise<string | null> {
  return invoke("export_word_book", { id, format });
}

/** Files of the reader's found damaged at the start, by the names they were set aside under. */
export function filesSetAside(): Promise<string[]> {
  return invoke("set_aside");
}

/** Where the reader's data (History, Word Books, settings, indexes) is kept. */
export interface DataDirectory {
  path: string;
  /** Whether it is where a new reader's data starts. */
  isDefault: boolean;
  /** Why it cannot be used, if it cannot (it may be on a drive that is not connected). */
  problem: string | null;
}

/** Why the data directory did not move; the data stays where it was. */
export type DataDirectoryError = { kind: "holdsData"; detail: string } | { kind: "failed"; detail: string };

export function getDataDirectory(): Promise<DataDirectory> {
  return invoke("data_directory");
}

function inDataDirectory(command: string, path: string): Promise<DataDirectory> {
  return invoke<DataDirectory>(command, { path }).catch((error: unknown) => {
    throw typed<DataDirectoryError>(error, ["holdsData", "failed"]);
  });
}

/** Moves the reader's data into `path` and uses it from then on. Rejects with a DataDirectoryError. */
export function moveDataDirectory(path: string): Promise<DataDirectory> {
  return inDataDirectory("move_data_directory", path);
}

/** Uses the data already in `path` (or starts afresh there) from then on. Rejects with a DataDirectoryError. */
export function switchDataDirectory(path: string): Promise<DataDirectory> {
  return inDataDirectory("use_data_directory", path);
}

// The Mini Window (apps/desktop/src-tauri/src/mini/mod.rs).

/** What the Mini Window is to look up. `serial` tells two summonses of the same text apart. */
export interface Summons {
  text: string;
  serial: number;
}

/** The event each summons of the Mini Window arrives with. */
export const SUMMONED = "mini-summoned";

/** The event that hands the main window a headword from the Mini Window. */
export const OPEN_IN_MAIN = "open-in-main";

/** The latest summons, for a Mini Window that loaded after it was sent. */
export function miniSummons(): Promise<Summons | null> {
  return invoke("mini_summons");
}

/** Closes the Mini Window and gives focus back to where the reader was. */
export function closeMini(): Promise<void> {
  return invoke("close_mini");
}

/** Closes the Mini Window and looks `headword` up in the main window, brought forward. */
export function openInMain(headword: string): Promise<void> {
  return invoke("open_in_main", { headword });
}

export type ShortcutRole = "lookUpSelection" | "showMainWindow";

/** The Mini Window's settings. Shortcuts are accelerators such as `Control+Alt+KeyD`; null is off. */
export interface MiniSettings {
  lookUpSelection: string | null;
  showMainWindow: string | null;
  /** Looks up whatever the reader copies. Off by default. */
  watchClipboard: boolean;
  /** Shortcuts another application already has. */
  unavailable: ShortcutRole[];
  /** Why the settings file could not be read, if it could not. */
  problem: string | null;
}

export function getMiniSettings(): Promise<MiniSettings> {
  return invoke("mini_settings");
}

/** Changes a global shortcut; null turns it off. Rejects with the reason when it is refused. */
export function setShortcut(role: ShortcutRole, accelerator: string | null): Promise<MiniSettings> {
  return invoke("set_shortcut", { role, accelerator });
}

export function setWatchClipboard(on: boolean): Promise<MiniSettings> {
  return invoke("set_watch_clipboard", { on });
}

/** Ends OpenDict, the Mini Window and its shortcuts included. */
export function quit(): Promise<void> {
  return invoke("quit");
}
