import { describe, expect, it } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { frameOf, openMini, pageOf, said, sayFromFrame } from "./test/interface";
import { CIDIAN, KOKUGO, LEARNER, type FakeShell } from "./test/shell";

const field = () => screen.getByRole<HTMLInputElement>("searchbox", { name: "Type a word" });
const summon = (shell: FakeShell, text: string, serial = 1) => shell.emit("mini-summoned", { text, serial });

describe("the Mini Window", () => {
  it("looks the selection up as the main window does, saying how it was found", async () => {
    const { shell } = await openMini();
    await summon(shell, "served");
    await pageOf("serve");
    expect(field().value).toBe("served");
    expect(screen.getByText(/Lemmatized/).textContent).toBe("Lemmatized served → serve");
    expect(screen.getAllByRole("region").map((section) => section.getAttribute("aria-label"))).toEqual([LEARNER.title, KOKUGO.title, CIDIAN.title]);
    for (const frame of screen.getAllByTitle(/^Entry from/)) expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(within(screen.getByRole("navigation")).getAllByRole("link")).toHaveLength(3);
    // Nothing in it changes how a Dictionary may behave.
    expect(screen.queryByRole("button", { name: "Allow network access" })).toBeNull();
  });

  it("selects the text, so that another word is typed over it", async () => {
    const { shell, user } = await openMini();
    await summon(shell, "serene");
    await pageOf("serene");
    await waitFor(() => expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6]));
    await user.keyboard("server");
    await pageOf("server");
  });

  it("shows a summons sent before it had loaded, and no older one after it", async () => {
    const { shell } = await openMini({ commands: { mini_summons: () => ({ text: "serene", serial: 3 }) } });
    await pageOf("serene");
    await summon(shell, "serve", 2);
    await pageOf("serene");
  });

  it("misses no summons sent while it is still loading", async () => {
    let listen = () => {};
    const { shell } = await openMini({ deafUntil: { "mini-summoned": new Promise((resolve) => (listen = resolve)) } });
    await summon(shell, "serene"); // nobody hears it
    listen();
    await pageOf("serene");
  });

  it("steps through the headwords with ↑ and ↓, and goes Back over followed links", async () => {
    const { shell, user } = await openMini();
    await summon(shell, "seren");
    await pageOf("serendipitous");
    await user.click(field());
    await user.keyboard("{ArrowDown}{Enter}");
    await pageOf("serendipity");
    sayFromFrame(LEARNER.title!, { opendict: "link", href: "entry://serene" });
    await pageOf("serene");
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await pageOf("serendipity");
    expect(shell.changes("history")).toEqual([
      { kind: "record", headword: "serendipity" },
      { kind: "record", headword: "serene" },
    ]);
  });

  it("offers the headwords that follow when no Dictionary has the word, and hands it on as typed", async () => {
    const { shell, user } = await openMini();
    await summon(shell, "serx");
    await screen.findByText("Nothing found for “serx”.");
    await user.click(screen.getByRole("button", { name: "Open in main window" }));
    expect(shell.sent("open_in_main")).toEqual([{ headword: "serx" }]);
    await user.click(screen.getByRole("button", { name: "さくら" }));
    await pageOf("さくら");
  });

  it("closes with Esc, from its search field and from an Entry, and with its button", async () => {
    const { shell, user } = await openMini();
    await summon(shell, "serene");
    await pageOf("serene");
    await user.keyboard("{Escape}");
    sayFromFrame(LEARNER.title!, { opendict: "escape" });
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(shell.sent("close_mini")).toHaveLength(3);
  });

  it("saves the word, follows changes made in the main window, and says when saving failed", async () => {
    const { shell, user } = await openMini();
    await summon(shell, "serve");
    await pageOf("serve");
    await user.click(screen.getByRole("button", { name: "Add to Word Book" }));
    await screen.findByRole("button", { name: "In Word Book" });
    expect(shell.changes("word_books")[0]).toMatchObject({ kind: "save", headword: "serve", dictionaryId: "learner" });
    expect(said()).toBe("Saved “serve” to Word Book.");
    await shell.emit("word-books", { books: [], current: null });
    await screen.findByRole("button", { name: "Add to Word Book" });
    shell.refuse("change_word_books", "the disk is full");
    await user.keyboard("{Control>}d{/Control}");
    await waitFor(() => expect(said()).toBe("That did not work: the disk is full"));
  });

  it("always has the line it speaks on, so that a screen reader notices", async () => {
    const { shell, user } = await openMini();
    const line = screen.getByRole("status");
    expect(line.textContent).toBe("");
    await summon(shell, "serve");
    await user.click(await screen.findByRole("button", { name: "Add to Word Book" }));
    await waitFor(() => expect(line.textContent).toContain("Saved “serve” to Word Book."));
  });

  it("saves a word from inside an Entry, but does not take it out from there", async () => {
    const { shell } = await openMini();
    await summon(shell, "serve");
    await pageOf("serve");
    const save = { opendict: "key", key: "d", code: "KeyD", altKey: false, ctrlKey: true, metaKey: false, shiftKey: false };
    sayFromFrame(LEARNER.title!, save);
    await screen.findByRole("button", { name: "In Word Book" });
    sayFromFrame(LEARNER.title!, save);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(shell.changes("word_books")).toHaveLength(1);
  });

  it("reads the Entries again when the main window changes what one of them may do", async () => {
    let allowNetwork = true;
    const entry = { dictionaryId: "learner", dictionaryTitle: LEARNER.title, src: "http://odentry.localhost/learner/?headword=serve", sound: null, pronunciation: null, asAuthored: false };
    const { shell } = await openMini({ commands: { look_up: () => ({ entries: [{ ...entry, allowNetwork }], failures: [] }) } });
    await summon(shell, "serve");
    await pageOf("serve");
    const before = frameOf(LEARNER.title!);
    allowNetwork = false; // withdrawn while the page is still up here
    await shell.emit("entries-changed");
    await waitFor(() => expect(frameOf(LEARNER.title!)).not.toBe(before));
    expect(before.isConnected).toBe(false);
  });

  it("takes a word out again only with a way back, note and all", async () => {
    const note = "calm";
    const { shell, user } = await openMini({
      wordBooks: { books: [{ id: 1, name: "Reading", words: [{ headword: "serene", dictionaryId: "learner", dictionaryTitle: "Learner's Dictionary", note, added: 0 }] }], current: 1 },
    });
    await summon(shell, "serene");
    await user.click(await screen.findByRole("button", { name: "In Word Book" }));
    await waitFor(() => expect(said()).toBe("Removed “serene” from Reading."));
    await user.keyboard("{Control>}z{/Control}");
    await screen.findByRole("button", { name: "In Word Book" });
    expect(shell.kept.wordBooks.books[0]!.words[0]!.note).toBe(note);
  });

  it("looks the word up again once a Dictionary that has it answers", async () => {
    const { shell } = await openMini({ library: { dictionaries: [] } });
    await summon(shell, "serve");
    await screen.findByText(/Nothing found/);
    shell.kept.library = { ...shell.kept.library, dictionaries: [{ id: "learner", title: "Learner's Dictionary", path: "/library/learner.mdx", entryCount: 5, size: 1, enabled: true, index: { state: "ready" } }] };
    await shell.emit("library", shell.kept.library);
    await waitFor(() => expect(screen.queryByText(/Nothing found/)).toBeNull());
    frameOf(LEARNER.title!);
  });

  it("opens empty, ready to type, when nothing was selected", async () => {
    const { shell } = await openMini();
    await summon(shell, "");
    expect(document.activeElement).toBe(field());
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Open in main window" }).disabled).toBe(true);
    expect(screen.queryByRole("heading")).toBeNull();
  });
});
