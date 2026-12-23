import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { EXPORT_FORMATS, exportWordBook, type ExportFormat, type SavedWord, type WordBooks, type WordBooksChange } from "../lib/ipc";
import { hintOf } from "../lib/keymap";
import { useMessages } from "../lib/messages";
import { composing, languageOf } from "../lib/text";
import { Button, IconButton, Lead, Meta, NameForm, PageHead, Tabs } from "./kit";

/** Exports a Word Book where the reader says, and says where that was. */
export function useExport() {
  const { t } = useI18n();
  const { attempt, say } = useMessages();
  return async (id: number, format: ExportFormat) => {
    const file = await attempt(exportWordBook(id, format));
    if (file) say({ text: t.exported(file) });
  };
}

/** The Word Books: a tab for each (the chosen one is the one words are saved to) and its words with their notes. */
export function WordBookPage({
  wordBooks,
  change,
  onLookUp,
}: {
  wordBooks: WordBooks;
  change: (change: WordBooksChange, news?: string) => Promise<WordBooks | null>;
  onLookUp: (headword: string) => void;
}) {
  const { t, locale } = useI18n();
  const exportBook = useExport();
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  const when = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }), [locale]);
  const { books, current } = wordBooks;
  const book = books.find((b) => b.id === current) ?? null;

  return (
    <article>
      <PageHead
        title={book?.name ?? t.wordBook}
        actions={
          book
            ? EXPORT_FORMATS.map((format) => (
                <Button key={format} disabled={book.words.length === 0} onClick={() => void exportBook(book.id, format)}>
                  {t.exportAs(format.toUpperCase())}
                </Button>
              ))
            : null
        }
      >
        {book ? <Meta>{t.wordCount(book.words.length)}</Meta> : null}
      </PageHead>

      <div className="pt-lg">
        <Tabs
          label={t.savingTo}
          tabs={books.map((b) => ({ key: b.id, name: b.name, count: b.words.length }))}
          current={current}
          onChoose={(id) => {
            setNaming(null);
            if (id !== null && id !== current) void change({ kind: "choose", id });
          }}
        >
          <Button quiet onClick={() => setNaming("new")}>
            {t.newWordBook}
          </Button>
          {book ? (
            <span className="ml-auto flex">
              <Button quiet onClick={() => setNaming("rename")}>
                {t.rename}
              </Button>
              <Button quiet onClick={() => void change({ kind: "delete", id: book.id }, t.wordBookDeleted(book.name, book.words.length))}>
                {t.delete}
              </Button>
            </span>
          ) : null}
        </Tabs>
        {naming ? (
          <NameForm
            key={naming}
            label={t.wordBookName}
            initial={naming === "rename" ? book?.name : ""}
            submit={naming === "rename" ? t.save : t.create}
            onSubmit={(name) => {
              setNaming(null);
              void change(naming === "rename" && book ? { kind: "rename", id: book.id, name } : { kind: "create", name });
            }}
            onCancel={() => setNaming(null)}
          />
        ) : null}
      </div>

      {book && book.words.length > 0 ? (
        <ul aria-label={book.name}>
          {book.words.map((word) => (
            <WordRow
              key={`${book.id} ${word.headword}`}
              word={word}
              added={when.format(word.added)}
              onLookUp={() => onLookUp(word.headword)}
              onNote={async (note) => (await change({ kind: "setNote", id: book.id, headword: word.headword, note }, t.noteKept(word.headword))) !== null}
              onRemove={() => void change({ kind: "remove", id: book.id, headword: word.headword }, t.removedFrom(word.headword, book.name))}
            />
          ))}
        </ul>
      ) : (
        <Lead quiet>{book ? t.emptyWordBook(hintOf("save")) : t.noWordBooks(hintOf("save"))}</Lead>
      )}
    </article>
  );
}

/**
 * A word's note while the reader writes it. The draft is kept when they leave the field or
 * the page goes away under it, and stays in the field until it has been: one that could
 * not be kept is still there to try again.
 */
function useNote(word: SavedWord, keep: (note: string) => Promise<boolean>) {
  const kept = word.note ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  /** The change still on its way to be kept, the latest if there are several. */
  const sending = useRef<{ note: string } | null>(null);

  function save() {
    if (draft === null) return;
    // As it was typed: the reader may only have gone to copy the word that follows a space.
    const note = draft.trim() === "" ? "" : draft;
    if (sending.current ? note === sending.current.note : note === kept) {
      if (!sending.current) setDraft(null);
      return;
    }
    const sent = { note };
    sending.current = sent;
    void keep(note).then((done) => {
      if (sending.current === sent) sending.current = null;
      if (done) setDraft((now) => (now === draft ? null : now));
    });
  }
  const leave = useEffectEvent(save);
  useEffect(() => () => leave(), []);

  return { note: draft ?? kept, changed: draft !== null && draft !== kept, write: setDraft, save, drop: () => setDraft(null) };
}

function WordRow({
  word,
  added,
  onLookUp,
  onNote,
  onRemove,
}: {
  word: SavedWord;
  added: string;
  onLookUp: () => void;
  /** Keeps a note; whether it was. */
  onNote: (note: string) => Promise<boolean>;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const { note, changed, write, save, drop } = useNote(word, onNote);
  return (
    // Rows out of sight cost no layout: a Word Book may hold thousands.
    <li className="flex min-h-line items-center gap-sm border-b border-hair [contain-intrinsic-size:auto_34px] [content-visibility:auto] hover:bg-hover">
      <button
        type="button"
        lang={languageOf(word.headword)}
        onClick={onLookUp}
        className="w-45 flex-none truncate rounded-sharp px-1 text-left font-serif text-index hover:bg-shade max-wide:w-32"
      >
        {word.headword}
      </button>
      {/* As tall as its note, in webviews that know field-sizing; a line of its own in others. */}
      <textarea
        rows={1}
        aria-label={t.noteFor(word.headword)}
        placeholder={t.addNote}
        value={note}
        // A note is one paragraph: Enter keeps it, and pasted lines run on.
        onChange={(event) => write(event.target.value.replace(/\s*\n\s*/g, " "))}
        onBlur={save}
        onKeyDown={(event) => {
          if (composing(event)) return;
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape" && changed) {
            event.preventDefault();
            drop();
          }
        }}
        className="my-0.75 min-h-row min-w-0 flex-1 resize-none rounded-sharp border border-transparent bg-transparent px-1.5 py-0.75 text-text field-sizing-content placeholder:text-transparent hover:border-field-rule hover:placeholder:text-text-secondary focus-visible:border-rule focus-visible:outline-1 focus-visible:placeholder:text-text-secondary"
      />
      <span className="w-40 flex-none truncate text-note text-text-secondary max-wide:hidden" title={word.dictionaryTitle}>
        {word.dictionaryTitle}
      </span>
      <span className="w-24 flex-none text-right text-label text-text-secondary tabular-nums max-narrow:hidden">{added}</span>
      <IconButton icon="close" label={t.removeWord(word.headword)} onClick={onRemove} />
    </li>
  );
}
