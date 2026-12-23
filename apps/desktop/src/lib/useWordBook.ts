import { useI18n } from "../i18n";
import { wordBooksStore } from "./ipc";
import type { Page } from "./lookup";
import { useStore } from "./useStore";

/**
 * The Word Books, and whether the word on the page is in the chosen one. Both windows save
 * it, or take it out, the same way: they say so, and offer to take that back.
 */
export function useWordBook(page: Page) {
  const { t } = useI18n();
  const { kept: wordBooks, change } = useStore(wordBooksStore);
  const book = wordBooks?.books.find((b) => b.id === wordBooks.current) ?? null;
  const saved = page.kind === "found" && (book?.words.some((word) => word.headword === page.headword) ?? false);

  /** Saves the word on the page, unless it is saved already. */
  function save() {
    if (page.kind !== "found" || saved) return;
    const { headword, entries } = page;
    const { dictionaryId, dictionaryTitle } = entries[0]!;
    void change({ kind: "save", headword, dictionaryId, dictionaryTitle, newBookName: t.wordBook }, ({ books, current }) =>
      t.savedTo(headword, books.find((b) => b.id === current)?.name ?? ""),
    );
  }

  function toggleSave() {
    if (!book || !saved) return save();
    const { headword } = page;
    void change({ kind: "remove", id: book.id, headword }, t.removedFrom(headword, book.name));
  }

  return { wordBooks, change, book, saved, save, toggleSave };
}
