import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { commandsFor } from "./commands";
import { BlankPage } from "./components/BlankPage";
import { CommandPalette } from "./components/CommandPalette";
import { CoverBand } from "./components/CoverBand";
import { EntryPage } from "./components/EntryPage";
import { HeadwordColumn, optionId, type ColumnItem, type ColumnList } from "./components/HeadwordColumn";
import { HowFound } from "./components/HowFound";
import { Button, Lead, Meta } from "./components/kit";
import { IndexingProgress, LibraryPage } from "./components/LibraryPage";
import { MissingPage, WaysOn } from "./components/MissingPage";
import { SearchField } from "./components/SearchField";
import { SettingsPage, type SettingsSection } from "./components/SettingsPage";
import { StatusLine } from "./components/StatusLine";
import { ThumbIndex, type ThumbIndexHandle } from "./components/ThumbIndex";
import { UpdateNotice } from "./components/UpdateNotice";
import { useExport, WordBookPage } from "./components/WordBookPage";
import { useI18n } from "./i18n";
import { systemScheme, useAppearance } from "./lib/appearance";
import { answering, answeringKey, isReady } from "./lib/answering";
import { soundUrl } from "./lib/entryLinks";
import {
  addLibraryFolder,
  chooseFolder,
  filesSetAside,
  historyStore,
  libraryStore,
  on,
  OPEN_IN_MAIN,
  quit,
  registerDictionary,
  removeLibraryFolder,
  rescanLibrary,
  setAllowNetwork,
  setAsAuthored,
  windowChrome,
  type AppearanceChange,
  type Entry,
  type ExportFormat,
  type Library,
  type RegisterError,
  type Stamped,
} from "./lib/ipc";
import { hintOf, useEscape, useShortcuts } from "./lib/keymap";
import { useLookup } from "./lib/lookup";
import { useMessages } from "./lib/messages";
import { quietly } from "./lib/quietly";
import { usePlaySound } from "./lib/sound";
import { useStore } from "./lib/useStore";
import { useWordBook } from "./lib/useWordBook";

/** What the page area shows: the page of the word looked up, or one of the app's own pages. */
type View = "page" | "library" | "settings" | "wordBook";

const NONE: ReadonlySet<string> = new Set();

/** The main window. */
export function App() {
  const { t } = useI18n();
  const { message, say, attempt, undo, undoByKey } = useMessages();
  const { appearance, setAppearance } = useAppearance();
  const playSound = usePlaySound();
  const exportBook = useExport();
  const titleBar = useWindowChrome();

  const libraryKept = useStore(libraryStore);
  const historyKept = useStore(historyStore);
  const library = libraryKept.kept;
  const history = historyKept.kept ?? [];

  const { lookup, text, column, page, word, trail, canGoBack, canGoForward } = useLookup((headword) => void historyKept.change({ kind: "record", headword }));
  const { wordBooks, change: changeWordBooks, book, saved, save, toggleSave } = useWordBook(page);

  const [view, setView] = useState<View>("page");
  /** The part of the settings asked for; a new object each time, so that it is gone to again. */
  const [settingsAt, setSettingsAt] = useState<{ section: SettingsSection | null }>({ section: null });
  /** The scans of the Library Folders under way. */
  const [scans, setScans] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  /** The list in the headword column. */
  const [list, setList] = useState<ColumnList>("suggestions");
  /** In a narrow window the column shows over the page while it is open, or while the reader types. */
  const [columnOpen, setColumnOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  /** The Dictionaries folded on the page with this id. */
  const [folded, setFolded] = useState<{ page: number; ids: ReadonlySet<string> }>({ page: 0, ids: NONE });

  const search = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const thumbs = useRef<ThumbIndexHandle>(null);

  const found = page.kind === "found" ? page : null;
  const onPage = view === "page";

  // The headword index from its start; and everything again when other Dictionaries answer.
  const answers = library && answeringKey(library);
  useEffect(() => void lookup.again(), [lookup, answers]);

  // Files of the reader's found damaged at the start: said once, with where they are.
  useEffect(() => {
    void attempt(filesSetAside()).then((files) => {
      if (files && files.length > 0) say({ text: t.setAside(files.join(", ")), problem: true, lasting: true });
    });
    // Once per window, in the language it opened in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A word handed over from the Mini Window.
  const handedOver = useEffectEvent((headword: string) => choose(headword));
  useEffect(() => on<string>(OPEN_IN_MAIN, (headword) => handedOver(headword)), []);

  // Another page or view starts at its top. (The page may change behind one of the app's own.)
  const place = view !== "page" ? view : page.kind === "found" ? page.id : page.kind === "missing" ? page.query : page.kind;
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    // The frame a followed link was in is gone, and the focus with it: on to the new page.
    if (document.activeElement === document.body) scroller.current?.querySelector("h1")?.focus({ preventScroll: true });
  }, [place]);
  // One of the app's own pages takes the focus (or part of it has), so that its keys work at once.
  useEffect(() => {
    if (view !== "page" && !scroller.current?.contains(document.activeElement)) scroller.current?.querySelector("h1")?.focus({ preventScroll: true });
  }, [view]);
  // A word chosen, or chosen once more: the next one is typed over it.
  useEffect(() => {
    if (document.activeElement === search.current) search.current?.select();
  }, [trail]);

  function show(next: View) {
    putColumnAway();
    setView(next);
  }

  function showSettings(section: SettingsSection | null) {
    setSettingsAt({ section });
    show("settings");
  }

  function putColumnAway() {
    setColumnOpen(false);
    setTyping(false);
  }

  /** Back to the page, ready for the next word. */
  function focusSearch() {
    show("page");
    search.current?.focus();
    search.current?.select();
  }

  /** The reader's query changed. */
  function ask(query: string) {
    setList("suggestions");
    setView("page");
    setTyping(true);
    void lookup.ask(query);
  }

  /** The reader chose a word outside the suggestions. */
  function choose(headword: string) {
    show("page");
    void lookup.follow(headword);
  }

  /** The reader typed a word outside the search field: the same as typing it there, and Enter. */
  function lookUpTyped(typed: string) {
    setList("suggestions");
    show("page");
    void lookup.ask(typed);
    void lookup.enter();
  }

  const words = list === "history" ? history : (book?.words ?? []).map((word) => word.headword);
  const items: ColumnItem[] = list === "suggestions" ? column.items : words.map((headword) => ({ headword }));
  const selected = list === "suggestions" ? column.selected : word === null ? -1 : words.indexOf(word);

  function move(by: number) {
    setView("page");
    if (list === "suggestions") void lookup.move(by);
    else if (words.length > 0) {
      const next = selected < 0 ? (by > 0 ? 0 : words.length - 1) : Math.max(0, Math.min(selected + by, words.length - 1));
      void lookup.preview(words[next]!);
    }
  }

  function commit() {
    if (list !== "suggestions" && selected >= 0) return choose(words[selected]!);
    show("page");
    void lookup.enter();
  }

  function pick(index: number) {
    if (list !== "suggestions") return choose(words[index]!);
    show("page");
    void lookup.pick(index);
  }

  function go(by: -1 | 1) {
    show("page");
    void lookup.go(by);
  }

  const sound = found && firstSound(found.entries);
  const foldedHere = found && folded.page === found.id ? folded.ids : NONE;

  function fold(ids: ReadonlySet<string>) {
    if (found) setFolded({ page: found.id, ids });
  }

  function toggleFold(dictionaryId: string) {
    const ids = new Set(foldedHere);
    if (!ids.delete(dictionaryId)) ids.add(dictionaryId);
    fold(ids);
  }

  /** Changes how one Dictionary's Entries show, then reads them again. */
  async function changeEntry(asking: Promise<void>) {
    if ((await attempt(asking.then(() => true))) !== null) await lookup.reread();
  }

  async function changeAppearance(change: AppearanceChange) {
    const kept = await attempt(setAppearance(change).then(() => true));
    if (kept !== null && "allAsAuthored" in change) await lookup.reread();
  }

  /** Runs a command that scans the Library Folders. Changes to the Library need not wait for it. */
  async function scan(command: () => Promise<Stamped<Library> | null>): Promise<Library | null> {
    setScans((scans) => scans + 1);
    const after = await attempt(command());
    setScans((scans) => scans - 1);
    if (after) libraryKept.hear(after);
    return after?.value ?? null;
  }

  async function addFolder() {
    const path = await attempt(chooseFolder());
    if (path === null) return;
    // At once: when the scan ends, the reader may be reading or typing again.
    show("library");
    await scan(() => addLibraryFolder(path));
  }

  async function removeFolder(path: string) {
    if (await scan(() => removeLibraryFolder(path))) say({ text: t.folderRemoved(path) });
  }

  async function register(path: string, email: string, code: string): Promise<RegisterError | null> {
    let refused: RegisterError | null = null;
    const after = await scan(() =>
      registerDictionary(path, email, code).catch((error: RegisterError) => {
        refused = error; // the form words it beside the fields it is about
        return null;
      }),
    );
    const title = after?.dictionaries.find((dictionary) => dictionary.path === path)?.title;
    if (title) say({ text: t.unlocked(title) });
    return refused;
  }

  async function switchGroup(group: string | null) {
    return libraryKept.change({ kind: "setCurrentGroup", group });
  }

  const forget = (headword: string) => void historyKept.change({ kind: "forget", headword }, t.forgotten(headword));
  const clearHistory = () => void historyKept.change({ kind: "clear" }, t.historyCleared);

  useShortcuts((shortcut, fromEntry) => {
    switch (shortcut.kind) {
      case "palette":
        return setPaletteOpen(true);
      case "quit":
        return void attempt(quit());
      case "focusSearch":
        return focusSearch();
      case "settings":
        return view === "settings" ? focusSearch() : showSettings(null);
      case "back":
        return go(-1);
      case "forward":
        return go(1);
      case "undo":
        return undoByKey();
      case "save":
        return !onPage ? undefined : fromEntry ? save() : toggleSave();
      case "pronounce":
        return sound && onPage ? playSound(sound) : false;
      case "jump":
        return thumbs.current?.jump(shortcut.index);
      case "previousDictionary":
        return thumbs.current?.step(-1);
      case "nextDictionary":
        return thumbs.current?.step(1);
      default:
        return false; // zoom is the Foundation's
    }
  });

  // Esc, where nothing nearer answers it, goes back to the search field.
  useEscape(focusSearch);

  const inUse = library ? answering(library).length : 0;
  const ready = library ? answering(library).filter(isReady).length : 0;
  const titles = {
    suggestions: column.browse ? t.headwordIndex : t.suggestions,
    history: t.history,
    wordBook: book?.name ?? t.wordBook,
  };
  const action =
    list === "history" && history.length > 0 ? (
      <Button quiet onClick={clearHistory}>
        {t.clear}
      </Button>
    ) : list === "wordBook" ? (
      <Button quiet onClick={() => show("wordBook")}>
        {t.manage}
      </Button>
    ) : null;

  return (
    <div className="grid h-full grid-cols-[var(--spacing-column)_minmax(0,1fr)] grid-rows-[48px_minmax(0,1fr)_auto] max-snug:grid-cols-[var(--spacing-column-snug)_minmax(0,1fr)] max-narrow:grid-cols-[minmax(0,1fr)]">
      <CoverBand
        titleBar={titleBar}
        groups={library?.groups ?? []}
        currentGroup={library?.currentGroup ?? null}
        onGroup={(group) => void switchGroup(group)}
        columnOpen={columnOpen || typing}
        onToggleColumn={() => {
          setTyping(false);
          setColumnOpen(!(columnOpen || typing));
        }}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        onGo={go}
        view={view}
        onCommands={() => setPaletteOpen(true)}
        onToggleView={(wanted) => (view === wanted ? focusSearch() : wanted === "settings" ? showSettings(null) : show(wanted))}
      >
        <SearchField
          ref={search}
          value={text}
          activeOption={selected >= 0 ? optionId(selected) : undefined}
          onType={(typed) => lookup.type(typed)}
          onQuery={ask}
          onMove={move}
          onCommit={commit}
          onPage={(by) => scroller.current?.scrollBy?.({ top: by * scroller.current.clientHeight * 0.9 })}
          onForget={list === "history" && selected >= 0 ? () => forget(words[selected]!) : undefined}
          onBlur={() => setTyping(false)}
        />
      </CoverBand>

      <HeadwordColumn
        title={titles[list]}
        action={action}
        note={list === "suggestions" ? <HowFound column={column} /> : null}
        items={items}
        selected={selected}
        // An index with nothing in it is no failed match: the page says why.
        empty={{ suggestions: column.browse ? "" : t.noMatchingHeadwords, history: t.noLookupsYet, wordBook: book ? t.emptyWordBook(hintOf("save")) : t.noWordBooks(hintOf("save")) }[list]}
        list={list}
        onList={setList}
        onPick={pick}
        onForget={list === "history" ? { label: t.forget, run: forget } : undefined}
        onNeedMore={list === "suggestions" ? () => void lookup.more() : undefined}
        open={columnOpen || typing}
      />

      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_auto] bg-paper">
        <main ref={scroller} aria-label={t.pageLabel} className="min-h-0 overflow-y-auto pt-4.5 pr-7.5 pb-12 pl-xl max-narrow:px-lg">
          {view === "library" && library ? (
            <LibraryPage
              library={library}
              actions={{
                scanning: scans > 0,
                addFolder: () => void addFolder(),
                removeFolder: (path) => void removeFolder(path),
                rescan: () => void scan(rescanLibrary),
                change: libraryKept.change,
                register,
              }}
            />
          ) : view === "settings" ? (
            <SettingsPage at={settingsAt} onAppearance={(change) => void changeAppearance(change)} />
          ) : view === "wordBook" && wordBooks ? (
            <WordBookPage wordBooks={wordBooks} change={changeWordBooks} onLookUp={choose} />
          ) : page.kind === "found" ? (
            <EntryPage
              key={page.id}
              page={page}
              meta={<Meta>{t.answeredOf(page.entries.length, Math.max(inUse, page.entries.length))}</Meta>}
              actions={
                <>
                  {sound ? (
                    <Button icon="sound" keys={hintOf("pronounce")} onClick={() => playSound(sound)}>
                      {t.pronounce}
                    </Button>
                  ) : null}
                  <Button icon="bookmark" keys={hintOf("save")} pressed={saved} onClick={toggleSave}>
                    {saved ? t.inWordBook : t.addToWordBook}
                  </Button>
                </>
              }
              controls={{
                folded: foldedHere,
                onFold: toggleFold,
                onAllowNetwork: (entry) => void changeEntry(setAllowNetwork(entry.dictionaryId, !entry.allowNetwork)),
                onAsAuthored: (entry) => void changeEntry(setAsAuthored(entry.dictionaryId, !entry.asAuthored)),
              }}
              onLookUp={choose}
              onEscape={focusSearch}
            />
          ) : page.kind === "missing" && ready > 0 ? (
            <MissingPage query={page.query} next={page.next} failures={page.failures} onSearch={choose}>
              <WaysOn
                query={page.query}
                groups={library?.groups ?? []}
                currentGroup={library?.currentGroup ?? null}
                onGoTo={(group, headword) => void switchGroup(group).then((switched) => switched && choose(headword))}
                onSearch={(pattern) => {
                  ask(pattern);
                  search.current?.focus();
                }}
              />
            </MissingPage>
          ) : page.kind === "failed" ? (
            <Lead>{t.lookupFailed(page.reason)}</Lead>
          ) : (
            <BlankPage library={library} inUse={inUse} ready={ready} history={history} wordBook={book} onAddFolder={() => void addFolder()} onShowLibrary={() => show("library")} onPick={choose} />
          )}
        </main>
        {onPage ? (
          <div className="min-h-0 w-42 max-wide:w-11.5">
            {found ? (
              <ThumbIndex
                ref={thumbs}
                notches={found.entries}
                unanswered={Math.max(0, inUse - found.entries.length - found.failures.length)}
                page={scroller}
                pageId={found.id}
              />
            ) : null}
          </div>
        ) : null}
      </div>

      <StatusLine>
        {library && !library.problem ? (
          <button type="button" onClick={() => show("library")} className="flex-none rounded-sharp px-1 -mx-1 hover:bg-shade hover:text-text">
            {t.libraryCount(inUse)}
          </button>
        ) : null}
        {library?.indexing ? <IndexingProgress indexing={library.indexing} /> : scans > 0 ? <span>{t.scanning}</span> : null}
        <UpdateNotice />
      </StatusLine>

      {paletteOpen ? (
        <CommandPalette
          commands={commandsFor(
            t,
            {
              entries: onPage && found ? found.entries : null,
              saved,
              canPronounce: onPage && sound !== null,
              canGoBack,
              canGoForward,
              canUndo: message?.undo !== undefined,
              onPage,
              library,
              wordBooks,
              hasHistory: history.length > 0,
              appearance,
              systemDark: systemScheme() === "dark",
            },
            {
              focusSearch,
              toggleSave,
              pronounce: () => sound && playSound(sound),
              go,
              undo,
              jump: (index) => thumbs.current?.jump(index),
              foldAll: (all) => fold(new Set(all ? found?.entries.map((entry) => entry.dictionaryId) : [])),
              showPage: focusSearch,
              showLibrary: () => show("library"),
              showSettings,
              showList: (wanted) => {
                setList(wanted);
                setColumnOpen(true);
              },
              showWordBook: () => show("wordBook"),
              exportWordBook: (id: number, format: ExportFormat) => void exportBook(id, format),
              chooseWordBook: (id) => void changeWordBooks({ kind: "choose", id }),
              clearHistory,
              switchGroup: (group) => void switchGroup(group),
              setAppearance: (change) => void changeAppearance(change),
              addFolder: () => void addFolder(),
              rescan: () => void scan(rescanLibrary),
              quit: () => void attempt(quit()),
            },
          )}
          onLookUp={lookUpTyped}
          onClose={() => setPaletteOpen(false)}
        />
      ) : null}
    </div>
  );
}

/**
 * Marks the document with the window's platform and material, which styles.css follows.
 * Returns whether the cover band is the title bar.
 */
function useWindowChrome(): boolean {
  const [titleBar, setTitleBar] = useState(false);
  useEffect(() => {
    void quietly(windowChrome(), "a plain solid window does as well").then((chrome) => {
      if (!chrome) return;
      const { dataset } = document.documentElement;
      dataset.platform = chrome.platform;
      if (chrome.material) dataset.material = chrome.material;
      else delete dataset.material;
      setTitleBar(chrome.platform === "macos");
    });
  }, []);
  return titleBar;
}

/** The URL of the first audio the Entries offer, in page order, or null. */
function firstSound(entries: Entry[]): string | null {
  for (const entry of entries) {
    const url = entry.sound ? soundUrl(entry.src, entry.sound) : null;
    if (url !== null) return url;
  }
  return null;
}
