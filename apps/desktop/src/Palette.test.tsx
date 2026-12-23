import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { matching, type Command } from "./components/CommandPalette";
import { openApp, pageOf, searchField } from "./test/interface";
import { KOKUGO, LEARNER, type FakeShellOptions } from "./test/shell";

async function openPalette(options?: FakeShellOptions, word?: string) {
  const opened = await openApp(options);
  if (word) {
    await opened.user.type(searchField(), `${word}{Enter}`);
    await pageOf(word);
  }
  await opened.user.keyboard("{Control>}k{/Control}");
  return opened;
}

const palette = () => screen.queryByRole("dialog", { name: "Command palette" });
const commands = () => within(palette()!).getAllByRole("option");
const labels = () => commands().map((row) => row.querySelector("span.truncate")!.textContent);

describe("the command palette", () => {
  it("opens from its button too, and lists the commands with their shortcuts", async () => {
    const { user } = await openApp();
    await user.click(screen.getByRole("button", { name: "Commands" }));
    const search = within(palette()!).getByRole("option", { name: "Go to the search field" });
    expect(search.querySelector("kbd")!.textContent).toBe("/");
    expect(labels()).not.toContain("Pronounce this word"); // no word on the page
  });

  it("offers what can be done with the word on the page", async () => {
    await openPalette({}, "serendipity");
    expect(labels()).toEqual(
      expect.arrayContaining(["Add this word to the Word Book", "Pronounce this word", "Collapse all dictionaries", `Go to ${LEARNER.title}`, `Go to ${KOKUGO.title}`]),
    );
  });

  it("ticks the Current Group, the theme and the interface language", async () => {
    await openPalette({ library: { groups: [{ id: "g", name: "Exam", dictionaries: [] }], currentGroup: "g" }, appearance: { theme: "dark", language: "en" } });
    const ticked = commands().filter((row) => row.getAttribute("aria-checked") === "true");
    expect(ticked.map((row) => row.querySelector("span.truncate")!.textContent)).toEqual(["Current Group: Exam", "Theme: Dark", "Interface language: English"]);
  });

  it("narrows to what is typed; arrows move round the list and Enter runs the command", async () => {
    const { user, shell } = await openPalette();
    await user.keyboard("theme");
    expect(labels().slice(0, 3)).toEqual(["Theme: Follow system (now Light)", "Theme: Light", "Theme: Dark"]);
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(palette()).toBeNull();
    await waitFor(() => expect(shell.appearance.theme).toBe("dark"));
  });

  it("offers a Lookup when no command matches", async () => {
    const { user } = await openPalette();
    await user.keyboard("serene");
    expect(labels()).toEqual(["Look up “serene”"]);
    await user.keyboard("{Enter}");
    await pageOf("serene");
  });

  it("looks that up as the search field would, base forms and all", async () => {
    const { user, shell } = await openPalette();
    await user.keyboard("served{Enter}");
    await pageOf("serve");
    await waitFor(() => expect(shell.kept.history).toEqual(["serve"]));
  });

  it("never runs a command on the Enter that ends an IME composition", async () => {
    await openPalette();
    fireEvent.keyDown(within(palette()!).getByRole("combobox"), { key: "Enter", keyCode: 229 });
    expect(palette()).toBeTruthy();
  });

  it("closes on Esc and gives the focus back, going no further", async () => {
    const { user } = await openApp();
    await user.click(screen.getByRole("button", { name: "Library" }));
    const head = await pageOf("Library");
    await user.keyboard("{Control>}k{/Control}{Escape}");
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(head);
  });

  it("leaves the window's shortcuts waiting while it is open", async () => {
    const { user, shell } = await openPalette({}, "serve");
    await user.keyboard("{Control>}d{/Control}");
    expect(shell.changes("word_books")).toEqual([]);
  });

  it("collapses and expands every Dictionary, and leads to parts of the settings", async () => {
    const { user } = await openPalette({}, "serve");
    await user.keyboard("collapse all{Enter}");
    expect(screen.getAllByRole("button", { name: "Expand" })).toHaveLength(3);
    await user.keyboard("{Control>}k{/Control}mini window{Enter}");
    await pageOf("Settings");
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Mini Window"));
  });

  it("switches between Word Books, and clears History with a way back", async () => {
    const { user, shell } = await openPalette({
      history: ["serve"],
      wordBooks: { books: [{ id: 1, name: "Reading", words: [] }, { id: 2, name: "Exam", words: [] }], current: 1 },
    });
    await user.keyboard("exam{Enter}");
    await waitFor(() => expect(shell.kept.wordBooks.current).toBe(2));
    await user.keyboard("{Control>}k{/Control}clear history{Enter}");
    await waitFor(() => expect(shell.kept.history).toEqual([]));
    await user.keyboard("{Control>}k{/Control}undo{Enter}");
    await waitFor(() => expect(shell.kept.history).toEqual(["serve"]));
  });
});

describe("matching commands", () => {
  const command = (label: string): Command => ({ id: label, label, run: () => {} });
  const find = (needle: string, ...all: string[]) => matching(all.map(command), needle).map((found) => found.label);

  it("wants every word, in any order and any case", () => {
    expect(find("book WORD", "Manage the Word Books", "Clear History", "Bookmark")).toEqual(["Manage the Word Books"]);
  });

  it("puts labels that start with the word before ones that merely hold it, else keeps the order", () => {
    expect(find("li", "Follow light", "Library", "Smaller slider", "Lists")).toEqual(["Library", "Lists", "Follow light", "Smaller slider"]);
  });

  it("finds words in languages without spaces", () => {
    expect(find("生词", "打开词库", "管理生词本")).toEqual(["管理生词本"]);
  });
});
