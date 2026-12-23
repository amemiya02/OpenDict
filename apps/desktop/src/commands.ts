import type { Command } from "./components/CommandPalette";
import type { SettingsSection } from "./components/SettingsPage";
import type { Catalogue } from "./i18n/en";
import { LANGUAGES } from "./i18n";
import { TEXT_SIZES, zoomStep } from "./lib/appearance";
import { EXPORT_FORMATS, type Appearance, type AppearanceChange, type Entry, type ExportFormat, type Library, type WordBooks } from "./lib/ipc";
import { hintOf, jumpHint } from "./lib/keymap";
import type { ColumnList } from "./components/HeadwordColumn";

/** Where the window stands, and what can be done there. */
export interface Surroundings {
  /** The Entries on the page, if a word is on it. */
  entries: Entry[] | null;
  /** Whether that word is in the chosen Word Book. */
  saved: boolean;
  canPronounce: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  /** What can be taken back is on the status line. */
  canUndo: boolean;
  onPage: boolean;
  library: Library | null;
  wordBooks: WordBooks | null;
  hasHistory: boolean;
  appearance: Appearance;
  systemDark: boolean;
}

export interface Doings {
  focusSearch: () => void;
  toggleSave: () => void;
  pronounce: () => void;
  go: (by: -1 | 1) => void;
  undo: () => void;
  jump: (index: number) => void;
  foldAll: (fold: boolean) => void;
  showPage: () => void;
  showLibrary: () => void;
  showSettings: (section: SettingsSection | null) => void;
  showList: (list: ColumnList) => void;
  showWordBook: () => void;
  exportWordBook: (id: number, format: ExportFormat) => void;
  chooseWordBook: (id: number) => void;
  clearHistory: () => void;
  switchGroup: (group: string | null) => void;
  setAppearance: (change: AppearanceChange) => void;
  addFolder: () => void;
  rescan: () => void;
  quit: () => void;
}

/** Every action of the main window, for the command palette, as things stand now. */
export function commandsFor(t: Catalogue, now: Surroundings, act: Doings): Command[] {
  const { entries, library, wordBooks, appearance } = now;
  const { theme, language, zoom, textSize, allAsAuthored } = appearance;
  const groups = library?.groups ?? [];
  const book = wordBooks?.books.find((b) => b.id === wordBooks.current);
  const offered: (Command | false | undefined)[] = [
    { id: "search", label: t.cFocus, keys: hintOf("focusSearch"), run: act.focusSearch },
    now.canUndo && { id: "undo", label: t.undo, keys: hintOf("undo"), run: act.undo },
    entries !== null && { id: "save", label: now.saved ? t.cUnsave : t.cSave, keys: hintOf("save"), run: act.toggleSave },
    now.canPronounce && { id: "pronounce", label: t.cPronounce, keys: hintOf("pronounce"), run: act.pronounce },
    now.canGoBack && { id: "back", label: t.back, keys: hintOf("back"), run: () => act.go(-1) },
    now.canGoForward && { id: "forward", label: t.forward, keys: hintOf("forward"), run: () => act.go(1) },
    entries !== null && { id: "fold", label: t.cFoldAll, run: () => act.foldAll(true) },
    entries !== null && { id: "unfold", label: t.cUnfoldAll, run: () => act.foldAll(false) },

    !now.onPage && { id: "page", label: t.cPage, keys: "Esc", run: act.showPage },
    { id: "library", label: t.cLibrary, run: act.showLibrary },
    { id: "settings", label: t.cSettings, keys: hintOf("settings"), run: () => act.showSettings(null) },
    { id: "word-book", label: t.cWordBook, run: act.showWordBook },
    { id: "list-suggestions", label: t.cList(t.suggestions), run: () => act.showList("suggestions") },
    { id: "list-history", label: t.cList(t.history), run: () => act.showList("history") },
    { id: "list-word-book", label: t.cList(t.wordBook), run: () => act.showList("wordBook") },

    ...(groups.length === 0
      ? []
      : [
          { id: "group", label: t.cGroup(t.wholeLibrary), checked: library!.currentGroup === null, run: () => act.switchGroup(null) },
          ...groups.map((group) => ({
            id: `group-${group.id}`,
            label: t.cGroup(group.name),
            checked: group.id === library!.currentGroup,
            run: () => act.switchGroup(group.id),
          })),
        ]),
    ...(wordBooks && wordBooks.books.length > 1
      ? wordBooks.books.map((b) => ({ id: `book-${b.id}`, label: t.cSaveTo(b.name), checked: b.id === wordBooks.current, run: () => act.chooseWordBook(b.id) }))
      : []),
    ...(book && book.words.length > 0
      ? EXPORT_FORMATS.map((format) => ({ id: `export-${format}`, label: t.cExport(book.name, format.toUpperCase()), run: () => act.exportWordBook(book.id, format) }))
      : []),
    now.hasHistory && { id: "clear-history", label: t.cClearHistory, run: act.clearHistory },
    { id: "add-folder", label: t.cAddFolder, run: act.addFolder },
    library !== null && library.folders.length > 0 && { id: "rescan", label: t.cRescan, run: act.rescan },

    { id: "theme-system", label: t.cTheme(t.followSystemNow(now.systemDark ? t.dark : t.light)), checked: theme === "system", run: () => act.setAppearance({ theme: "system" }) },
    { id: "theme-light", label: t.cTheme(t.light), checked: theme === "light", run: () => act.setAppearance({ theme: "light" }) },
    { id: "theme-dark", label: t.cTheme(t.dark), checked: theme === "dark", run: () => act.setAppearance({ theme: "dark" }) },
    { id: "as-authored", label: t.allAsAuthored, checked: allAsAuthored, run: () => act.setAppearance({ allAsAuthored: !allAsAuthored }) },
    { id: "language", label: t.cLanguage(t.followSystem), checked: !language, run: () => act.setAppearance({ language: null }) },
    ...LANGUAGES.map(([code, name]) => ({ id: `language-${code}`, label: t.cLanguage(name), checked: language === code, run: () => act.setAppearance({ language: code }) })),
    { id: "zoom-in", label: t.zoomIn, keys: hintOf("zoomIn"), run: () => act.setAppearance({ zoom: zoomStep(zoom, 1) }) },
    { id: "zoom-out", label: t.zoomOut, keys: hintOf("zoomOut"), run: () => act.setAppearance({ zoom: zoomStep(zoom, -1) }) },
    { id: "zoom-reset", label: t.zoomReset, keys: hintOf("zoomReset"), run: () => act.setAppearance({ zoom: 100 }) },
    textSize < TEXT_SIZES.max && { id: "text-larger", label: t.largerText, run: () => act.setAppearance({ textSize: textSize + 1 }) },
    textSize > TEXT_SIZES.min && { id: "text-smaller", label: t.smallerText, run: () => act.setAppearance({ textSize: textSize - 1 }) },
    { id: "mini-settings", label: t.cMiniSettings, run: () => act.showSettings("mini-window") },
    { id: "move-data", label: t.cMoveData, run: () => act.showSettings("your-data") },
    { id: "quit", label: t.cQuit, keys: hintOf("quit"), run: act.quit },

    // Last: there may be as many as there are Dictionaries.
    ...(entries ?? []).map((entry, index) => ({ id: `jump-${entry.dictionaryId}`, label: t.cJump(entry.dictionaryTitle), keys: jumpHint(index), run: () => act.jump(index) })),
  ];
  return offered.filter((command): command is Command => Boolean(command));
}
