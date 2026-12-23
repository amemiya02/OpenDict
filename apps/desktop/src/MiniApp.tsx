import { useEffect, useEffectEvent, useRef } from "react";
import { EntryPage } from "./components/EntryPage";
import { HowFound } from "./components/HowFound";
import { Button, Hint, IconButton, Lead, Note } from "./components/kit";
import { MissingPage } from "./components/MissingPage";
import { SearchField } from "./components/SearchField";
import { StatusLine } from "./components/StatusLine";
import { ThumbIndex, type ThumbIndexHandle } from "./components/ThumbIndex";
import { useI18n } from "./i18n";
import { answeringKey } from "./lib/answering";
import { closeMini, ENTRIES_CHANGED, historyStore, libraryStore, miniSummons, on, openInMain, SUMMONED, type Library, type Stamped, type Summons } from "./lib/ipc";
import { hintOf, useEscape, useShortcuts } from "./lib/keymap";
import { useLookup } from "./lib/lookup";
import { useMessages } from "./lib/messages";
import { useWordBook } from "./lib/useWordBook";

/**
 * The Mini Window: the search field, the page in miniature with its thumb index, and a
 * foot with Add to Word Book and Open in main window. The shell summons it with the text
 * the reader selected in another application, which it looks up as the main window would.
 * Esc closes it, and the shell gives the focus back to where the reader was.
 */
export function MiniApp() {
  const { t } = useI18n();
  const { attempt, undoByKey } = useMessages();
  // This window adds to History without seeing it.
  const { lookup, text, column, page } = useLookup((headword) => void attempt(historyStore.change({ kind: "record", headword })));
  const { saved, save, toggleSave } = useWordBook(page);
  const field = useRef<HTMLInputElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const thumbs = useRef<ThumbIndexHandle>(null);
  const latest = useRef(0);

  const found = page.kind === "found" ? page : null;

  const summoned = useEffectEvent((summons: Summons | null | undefined) => {
    if (!summons || summons.serial <= latest.current) return;
    latest.current = summons.serial;
    void lookup.ask(summons.text);
    // Ready to correct the word, or to type another over it.
    field.current?.focus({ preventScroll: true });
    requestAnimationFrame(() => field.current?.select());
  });
  // A summons may have been sent before this window was listening: the latest one is kept.
  useEffect(
    () =>
      on<Summons>(
        SUMMONED,
        (summons) => summoned(summons),
        () => void attempt(miniSummons()).then((latest) => summoned(latest)),
      ),
    [attempt],
  );

  // The main window changed how a Dictionary's Entries show, or whether it may use the network.
  useEffect(() => on(ENTRIES_CHANGED, () => void lookup.reread()), [lookup]);

  // Other Dictionaries answer now: one was indexed, say, while this window said there was no match.
  useEffect(() => {
    let answers: string | null = null;
    return on<Stamped<Library>>(libraryStore.name, ({ value }) => {
      const now = answeringKey(value);
      if (now !== answers) void lookup.again();
      answers = now;
    });
  }, [lookup]);

  const place = found ? found.id : page.kind === "missing" ? page.query : page.kind;
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [place]);

  const close = () => void attempt(closeMini());

  useShortcuts((shortcut, fromEntry) => {
    switch (shortcut.kind) {
      case "save":
        return fromEntry ? save() : toggleSave();
      case "undo":
        return undoByKey();
      case "back":
        return void lookup.go(-1);
      case "forward":
        return void lookup.go(1);
      case "focusSearch":
        return field.current?.select();
      case "jump":
        return thumbs.current?.jump(shortcut.index);
      case "previousDictionary":
        return thumbs.current?.step(-1);
      case "nextDictionary":
        return thumbs.current?.step(1);
      default:
        return false;
    }
  });
  useEscape(close);

  const wanted = found?.headword ?? text.trim();
  return (
    <div className="grid h-full grid-rows-[40px_minmax(0,1fr)_auto] bg-paper">
      <header data-cover="" data-tauri-drag-region className="flex items-center gap-xs bg-cover pr-1.5 pl-sm text-on-cover select-none">
        <SearchField
          compact
          ref={field}
          value={text}
          onType={(typed) => lookup.type(typed)}
          onQuery={(query) => void lookup.ask(query)}
          onMove={(by) => void lookup.move(by)}
          onCommit={() => void lookup.enter()}
          onPage={(by) => scroller.current?.scrollBy?.({ top: by * scroller.current.clientHeight * 0.9 })}
        />
        <IconButton onCover icon="close" label={t.close} onClick={close} />
      </header>

      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_auto]">
        <main ref={scroller} aria-label={t.pageLabel} className="min-h-0 overflow-y-auto pt-2.5 pr-3.5 pb-lg pl-4.5">
          {found ? (
            <>
              {column.lemma || column.near ? (
                <div className="pb-1">
                  <Note>
                    <HowFound column={column} />
                  </Note>
                </div>
              ) : null}
              <EntryPage key={found.id} page={found} onLookUp={(headword) => void lookup.follow(headword)} onEscape={close} />
            </>
          ) : page.kind === "missing" ? (
            <MissingPage compact query={page.query} next={page.next} failures={page.failures} onSearch={(headword) => void lookup.follow(headword)} />
          ) : page.kind === "failed" ? (
            <Lead>{t.lookupFailed(page.reason)}</Lead>
          ) : null}
        </main>
        <div className="min-h-0 w-7.5">{found ? <ThumbIndex compact ref={thumbs} notches={found.entries} page={scroller} pageId={found.id} /> : null}</div>
      </div>

      <footer>
        <div className="flex h-10 items-center gap-1.5 border-t border-rule px-sm select-none">
          <Button icon="bookmark" pressed={saved} disabled={!found} title={hintOf("save")} onClick={toggleSave}>
            {saved ? t.inWordBook : t.addToWordBook}
          </Button>
          <Button disabled={!wanted} onClick={() => void attempt(openInMain(wanted))}>
            {t.openInMain}
          </Button>
          <span className="ml-auto flex items-center gap-1 text-label text-text-secondary">
            <Hint boxed keys="Esc" /> {t.close}
          </span>
        </div>
        <StatusLine />
      </footer>
    </div>
  );
}
