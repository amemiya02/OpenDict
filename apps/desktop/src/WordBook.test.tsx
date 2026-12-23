import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { headwords, openApp, pageOf, said, searchField } from "./test/interface";
import type { SavedWord, WordBooks } from "./lib/ipc";

const word = (headword: string, note: string | null = null): SavedWord => ({ headword, dictionaryId: "learner", dictionaryTitle: "Learner's Dictionary", note, added: Date.UTC(2026, 10, 3) });
const TWO: WordBooks = {
  books: [
    { id: 1, name: "Reading", words: [word("serene", "calm"), word("serve")] },
    { id: 2, name: "Exam", words: [word("さくら")] },
  ],
  current: 1,
};

/** Opens the Word Books' own page. */
async function openPage(wordBooks?: WordBooks) {
  const opened = await openApp({ wordBooks });
  await opened.user.click(screen.getByRole("button", { name: "Word Book" }));
  await opened.user.click(screen.getByRole("button", { name: "Manage" }));
  return opened;
}

const rows = () => within(screen.getByRole("list", { name: /Reading|Exam/ })).getAllByRole("listitem");

describe("saving words", () => {
  it("Ctrl+D saves the word with the Dictionary it came from, making the first Word Book; Undo takes it back", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    await user.keyboard("{Control>}d{/Control}");
    const button = await screen.findByRole("button", { name: "In Word Book" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(said()).toBe("Saved “serve” to Word Book.");
    expect(shell.changes("word_books")[0]).toEqual({
      kind: "save",
      headword: "serve",
      dictionaryId: "learner",
      dictionaryTitle: "Learner's Dictionary",
      newBookName: "Word Book",
    });
    await user.keyboard("{Control>}z{/Control}");
    await screen.findByRole("button", { name: "Add to Word Book" });
    expect(shell.kept.wordBooks.books).toEqual([]);
  });

  it("the page's button takes a saved word out again, and Undo keeps its note", async () => {
    const { user, shell } = await openApp({ wordBooks: TWO });
    await user.type(searchField(), "serene{Enter}");
    await user.click(await screen.findByRole("button", { name: "In Word Book" }));
    await waitFor(() => expect(said()).toBe("Removed “serene” from Reading."));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("button", { name: "In Word Book" });
    expect(shell.kept.wordBooks.books[0]!.words[0]!.note).toBe("calm");
  });

  it("a word the other window has just saved is not taken out by saving it here", async () => {
    const { user, shell } = await openApp({ wordBooks: TWO });
    await user.type(searchField(), "server{Enter}");
    await screen.findByRole("button", { name: "Add to Word Book" });
    shell.kept.wordBooks.books[0]!.words.unshift(word("server", "from the other window")); // not heard of here yet
    await user.keyboard("{Control>}d{/Control}");
    await screen.findByRole("button", { name: "In Word Book" });
    expect(shell.kept.wordBooks.books[0]!.words[0]).toMatchObject({ headword: "server", note: "from the other window" });
  });

  it("the undo offer goes when the other window changes the Word Books", async () => {
    const { user, shell } = await openApp({ wordBooks: TWO });
    await user.type(searchField(), "server{Enter}");
    await user.click(await screen.findByRole("button", { name: "Add to Word Book" }));
    await waitFor(() => expect(said()).toBe("Saved “server” to Reading."));
    await shell.emit("word-books", shell.kept.wordBooks);
    expect(said()).toBeNull();
  });

  it("says when a word could not be saved, and the word stays unsaved", async () => {
    const { user, shell } = await openApp();
    shell.refuse("change_word_books", "the disk is full");
    await user.type(searchField(), "serve{Enter}");
    await user.click(await screen.findByRole("button", { name: "Add to Word Book" }));
    await waitFor(() => expect(said()).toBe("That did not work: the disk is full"));
    screen.getByRole("button", { name: "Add to Word Book" });
  });
});

describe("the chosen Word Book", () => {
  it("lists its words in the column and on the empty page", async () => {
    const { user } = await openApp({ wordBooks: TWO });
    within(screen.getByRole("region", { name: "Reading" })).getByRole("button", { name: "serve" });
    await user.click(screen.getByRole("button", { name: "Word Book" }));
    expect(headwords()).toEqual(["serene", "serve"]);
    await user.click(screen.getByRole("option", { name: "serve" }));
    await pageOf("serve");
  });

  it("without any, the column says how to start one", async () => {
    const { user } = await openApp();
    await user.click(screen.getByRole("button", { name: "Word Book" }));
    screen.getByText("No Word Books yet. Press Ctrl D on a word’s page to start one.");
  });
});

describe("the Word Books' page", () => {
  it("chooses which Word Book words are saved to by its tab", async () => {
    const { user, shell } = await openPage(TWO);
    await pageOf("Reading");
    await user.click(screen.getByRole("button", { name: "Exam1" }));
    await pageOf("Exam");
    expect(shell.kept.wordBooks.current).toBe(2);
    expect(rows()).toHaveLength(1);
  });

  it("makes, renames and deletes Word Books; a deleted one comes back whole", async () => {
    const { user, shell } = await openPage(TWO);
    await user.click(screen.getByRole("button", { name: "New Word Book…" }));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Travel{Enter}");
    await pageOf("Travel");
    await user.click(screen.getByRole("button", { name: "Rename" }));
    await user.keyboard("Trips{Enter}"); // the old name is selected
    await pageOf("Trips");
    await user.click(screen.getByRole("button", { name: "Reading2" }));
    await pageOf("Reading");
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(said()).toBe("“Reading” and its 2 words deleted."));
    expect(shell.kept.wordBooks.books.map((book) => book.name)).toEqual(["Exam", "Trips"]);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await pageOf("Reading");
    expect(rows()).toHaveLength(2);
  });

  it("keeps a note when the reader leaves it, and Esc leaves the old one", async () => {
    const { user, shell } = await openPage(TWO);
    const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note for serve" });
    await user.type(note(), "a tennis serve{Enter}");
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words[1]!.note).toBe("a tennis serve"));
    await user.type(note(), " or two{Escape}");
    expect(note().value).toBe("a tennis serve");
    await user.click(note());
    await user.paste("\nin two\n lines");
    expect(note().value).toBe("a tennis serve in two lines");
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(note().value).toBe(""));
  });

  it("goes on with a note after a look into another application", async () => {
    const { user, shell } = await openPage(TWO);
    const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note for serve" });
    await user.type(note(), "see ");
    fireEvent.blur(note()); // the window's focus goes, the caret stays
    await waitFor(() => expect(shell.changes("word_books")).toHaveLength(1));
    await user.paste("Exam, p. 3");
    expect(note().value).toBe("see Exam, p. 3");
    await user.clear(note());
    await user.type(note(), "   {Enter}");
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words[1]!.note).toBeNull());
    expect(note().value).toBe("");
  });

  it("keeps a note still being written when the page goes away under it", async () => {
    const { user, shell } = await openPage(TWO);
    await user.type(screen.getByRole("textbox", { name: "Note for serve" }), "to put the ball in play");
    await user.keyboard("{Control>},{/Control}");
    await pageOf("Settings");
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words[1]!.note).toBe("to put the ball in play"));
    expect(shell.changes("word_books")).toHaveLength(1);
  });

  it("keeps the note as it was left last, even one put back while the change before is on its way", async () => {
    const { user, shell } = await openPage(TWO);
    const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note for serve" });
    await user.type(note(), "old{Enter}");
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words[1]!.note).toBe("old"));
    const release = shell.hold("change_word_books");
    for (const text of ["new", "old"]) {
      await user.clear(note());
      await user.type(note(), `${text}{Enter}`);
    }
    await release();
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words[1]!.note).toBe("old"));
    expect(note().value).toBe("old");
  });

  it("leaves a note that could not be kept in its field, to be tried again", async () => {
    const { user, shell } = await openPage(TWO);
    const note = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Note for serve" });
    shell.refuse("change_word_books", "the disk is full");
    await user.type(note(), "to put the ball in play{Enter}");
    await waitFor(() => expect(said()).toBe("That did not work: the disk is full"));
    await shell.emit("word-books", shell.kept.wordBooks); // the other window's news changes nothing here
    expect(note().value).toBe("to put the ball in play");
    shell.refuse("change_word_books");
    await user.click(note());
    await user.tab();
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words[1]!.note).toBe("to put the ball in play"));
  });

  it("goes on with a note while another one is taken back", async () => {
    const { user, shell } = await openPage(TWO);
    const note = (headword: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name: `Note for ${headword}` });
    await user.type(note("serene"), " and clear{Enter}");
    await waitFor(() => expect(said()).toBe("Note for “serene” saved."));
    await user.type(note("serve"), "half a no");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(note("serene").value).toBe("calm"));
    expect(note("serve").value).toBe("half a no");
    expect(document.activeElement).toBe(note("serve"));
    await user.keyboard("te{Enter}");
    await waitFor(() => expect(shell.kept.wordBooks.books[0]!.words.map((saved) => saved.note)).toEqual(["calm", "half a note"]));
  });

  it("removes a word, and takes that back", async () => {
    const { user } = await openPage(TWO);
    await user.click(screen.getByRole("button", { name: "Remove serene" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(rows()).toHaveLength(2));
  });

  it("exports as CSV or TSV where the reader says, and tells where", async () => {
    const { user, shell } = await openPage(TWO);
    await user.click(screen.getByRole("button", { name: "Export as CSV…" }));
    await waitFor(() => expect(said()).toBe("Exported to /exports/Word Book.csv"));
    await user.keyboard("{Control>}k{/Control}as tsv{Enter}");
    await waitFor(() => expect(said()).toBe("Exported to /exports/Word Book.tsv"));
    expect(shell.sent("export_word_book")).toEqual([
      { id: 1, format: "csv" },
      { id: 1, format: "tsv" },
    ]);
  });

  it("says nothing when the reader closes the export dialog", async () => {
    const { user } = await openApp({ wordBooks: TWO, commands: { export_word_book: () => null } });
    await user.click(screen.getByRole("button", { name: "Word Book" }));
    await user.click(screen.getByRole("button", { name: "Manage" }));
    await user.click(screen.getByRole("button", { name: "Export as CSV…" }));
    expect(said()).toBeNull();
  });
});
