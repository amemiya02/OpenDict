import { useI18n } from "../i18n";
import type { Library, WordBook } from "../lib/ipc";
import { EmptyLibrary } from "./LibraryPage";
import { Button, Lead, WordList } from "./kit";

/** How many words each list on the page offers. */
const SHOWN = 24;

/**
 * The page before anything is looked up: how to start, the words looked up lately and those
 * in the chosen Word Book. When no Dictionary can answer, typed or not, it says why and what
 * to do: add some, wait for the Library or the first indexing, or enable one.
 */
export function BlankPage({
  library,
  inUse,
  ready,
  history,
  wordBook,
  onAddFolder,
  onShowLibrary,
  onPick,
}: {
  /** Null until it has been opened. */
  library: Library | null;
  /** How many Dictionaries Lookups run against, and how many of them are indexed. */
  inUse: number;
  ready: number;
  history: string[];
  wordBook: WordBook | null;
  onAddFolder: () => void;
  onShowLibrary: () => void;
  onPick: (headword: string) => void;
}) {
  const { t } = useI18n();
  if (library?.problem) return <Lead>{t.libraryUnavailable(library.problem)}</Lead>;
  if (library?.dictionaries.length === 0) {
    return (
      <>
        <EmptyLibrary onAddFolder={onAddFolder} />
        {library.failures.length > 0 ? (
          <div className="pt-md">
            <Button onClick={onShowLibrary}>{t.failedCount(library.failures.length)}</Button>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <>
      {!library ? (
        <div className="animate-late">
          <Lead quiet>{t.openingLibrary}</Lead>
        </div>
      ) : ready > 0 ? (
        <Lead quiet>{t.startHint}</Lead>
      ) : library.indexing ? (
        <Lead>{t.indexingFirst}</Lead>
      ) : (
        <>
          <Lead>{inUse > 0 ? t.notIndexedCount(inUse) : t.noneAnswer}</Lead>
          <Button onClick={onShowLibrary}>{t.library}</Button>
        </>
      )}
      <WordList heading={t.recentLookups} words={history.slice(0, SHOWN)} onPick={onPick} />
      {wordBook ? <WordList heading={wordBook.name} words={wordBook.words.slice(0, SHOWN).map((word) => word.headword)} onPick={onPick} /> : null}
    </>
  );
}
