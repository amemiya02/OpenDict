import { describe, expect, it } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Lookup } from "./lib/lookup";
import { currentHeadword, headwords, openApp, pageOf, said, searchField } from "./test/interface";
import { fakeShell, LEARNER, type FakeShell } from "./test/shell";

const column = () => screen.getByRole("complementary", { name: "Headword column" });
const tab = (name: string) => within(column()).getByRole("button", { name });
const numbered = (letter: string, count: number) => Array.from({ length: count }, (_, i) => `${letter}${String(i).padStart(3, "0")}`);

describe("suggestions", () => {
  it("open on the headword index, then follow what is typed and carry on through the index", async () => {
    const { user } = await openApp();
    within(column()).getByRole("heading", { name: "Headword index" });
    expect(headwords()[0]).toBe("serendipitous");
    await user.type(searchField(), "serv");
    await pageOf("serve");
    within(column()).getByRole("heading", { name: "Suggestions" });
    expect(headwords()).toEqual(["serve", "server", "さくら", "たべる", "词典"]);
    expect(currentHeadword()).toBe("serve");
  });

  it("say how many Dictionaries have a headword only when several do", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serv");
    expect((await screen.findByRole("option", { name: "serve, in 3 dictionaries" })).textContent).toBe("serve3 dictionaries");
    expect(screen.getByRole("option", { name: "server" }).textContent).toBe("server");
  });

  it("move with ↑ and ↓, showing each word but leaving the text; Enter chooses and the next word is typed over it", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "seren{ArrowDown}");
    await pageOf("serendipity");
    expect(searchField().value).toBe("seren");
    expect(shell.changes("history")).toEqual([]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(searchField().value).toBe("serendipity"));
    await waitFor(() => expect(shell.kept.history).toEqual(["serendipity"]));
    await user.keyboard("serve");
    expect(searchField().value).toBe("serve");
  });

  it("select the word once more when it is chosen once more", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await waitFor(() => expect(searchField().selectionEnd).toBe(5));
    await user.keyboard("serve{Enter}");
    await waitFor(() => expect([searchField().selectionStart, searchField().selectionEnd]).toEqual([0, 5]));
    await user.keyboard("serene");
    expect(searchField().value).toBe("serene");
  });

  it("never carry on one query with the headwords of the one before", async () => {
    const shell = fakeShell({ dictionaries: [{ ...LEARNER, words: [...numbered("a", 150), "b"] }] });
    const lookup = new Lookup();
    await lookup.ask("a");
    const answered = shell.hold("suggest");
    const continued = shell.hold("suggest_after");
    const asked = lookup.ask("b");
    const more = lookup.more(); // the last of the scrolling
    await answered();
    await asked;
    await continued();
    await more;
    expect(lookup.get().column.items.map((item) => item.headword)).toEqual(["b"]);
    // And the list that is there does carry on.
    await lookup.ask("a");
    await lookup.more();
    expect(lookup.get().column.items).toHaveLength(151);
  });

  it("choose a clicked headword and keep the column where it is", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "se");
    await user.click(await screen.findByRole("option", { name: "server" }));
    await pageOf("server");
    expect(currentHeadword()).toBe("server");
    expect(headwords()[0]).toBe("serendipitous");
    expect(document.activeElement).toBe(searchField());
    await waitFor(() => expect(shell.kept.history).toEqual(["server"]));
  });

  it("say how the word was found: by its base form, by a close spelling, or not at all", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "served");
    await pageOf("serve");
    expect(column().querySelector("p")!.textContent).toBe("Lemmatized served → serve");
    await user.clear(searchField());
    await user.type(searchField(), "sevre");
    await waitFor(() => expect(column().querySelector("p")!.textContent).toBe("No exact match. Close headwords:"));
    await pageOf("serve");
    await user.clear(searchField());
    await user.type(searchField(), "serx");
    await waitFor(() => expect(column().querySelector("p")!.textContent).toBe("No match. Next in the headword index:"));
  });

  it("never look up or commit while an IME is composing", async () => {
    const { shell } = await openApp();
    const field = searchField();
    shell.calls.length = 0;
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: "さk" }, isComposing: true });
    fireEvent.keyDown(field, { key: "ArrowDown", isComposing: true });
    const enter = fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
    expect(enter).toBe(false); // the form must not submit
    expect(field.value).toBe("さk");
    expect(shell.calls).toEqual([]);
    fireEvent.input(field, { target: { value: "さくら" }, isComposing: true });
    fireEvent.compositionEnd(field);
    await pageOf("さくら");
  });

  it("draw only the rows near the ones in sight, however many there are", async () => {
    const words = numbered("a", 100);
    const { user } = await openApp({ dictionaries: [{ ...LEARNER, words }] });
    await user.type(searchField(), "a");
    await pageOf("a000");
    const rows = screen.getAllByRole("option");
    expect(rows.length).toBeLessThan(words.length);
    expect(rows[0]!.getAttribute("aria-setsize")).toBe("100");
    expect(rows[5]!.getAttribute("aria-posinset")).toBe("6");
    // The list is as tall as all of them.
    const list = screen.getByRole("listbox");
    expect(rows.length * 26 + parseFloat(list.style.paddingTop) + parseFloat(list.style.paddingBottom)).toBe(words.length * 26);
  });
});

describe("while the shell takes its time", () => {
  const enable = async (shell: FakeShell, enabled: boolean, ids?: string[]) => {
    const library = structuredClone(shell.kept.library);
    for (const dictionary of library.dictionaries) if (!ids || ids.includes(dictionary.id)) dictionary.enabled = enabled;
    shell.kept.library = library;
    await shell.emit("library", library);
  };

  it("what the reader does after Back takes its place", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serene{Enter}");
    await pageOf("serene");
    const release = shell.hold("look_up", ({ headword }) => headword === "server");
    await user.clear(searchField());
    await user.type(searchField(), "server{Enter}");
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await user.clear(searchField());
    await user.type(searchField(), "さくら");
    await release();
    await pageOf("さくら");
    expect(searchField().value).toBe("さくら");
  });

  it("Back pressed twice goes back twice", async () => {
    const { user, shell } = await openApp({ history: [] });
    for (const word of ["serene", "serve", "server"]) {
      await user.clear(searchField());
      await user.type(searchField(), `${word}{Enter}`);
      await waitFor(() => expect(shell.kept.history[0]).toBe(word));
    }
    await user.keyboard("{Alt>}{ArrowLeft}{ArrowLeft}{/Alt}");
    await pageOf("serene");
  });

  it("a word the reader stepped to stays theirs when no Dictionary has it for a while", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "seren{ArrowDown}");
    await pageOf("serendipity");
    await enable(shell, false);
    await waitFor(() => expect(screen.queryByRole("heading", { name: "【serendipity】" })).toBeNull());
    await enable(shell, true);
    await pageOf("serendipity");
    expect(currentHeadword()).toBe("serendipity");
    expect(searchField().value).toBe("seren");
  });

  it("the column marks no other word when the one on the page is gone from it", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "se");
    await user.click(await screen.findByRole("option", { name: "serene" }));
    await pageOf("serene");
    await enable(shell, false, ["learner"]);
    await screen.findByText("Nothing found for “serene”.");
    expect(headwords()[0]).toBe("serendipity");
    expect(currentHeadword()).toBeUndefined();
  });

  it("what an IME is still composing is left alone when the Dictionaries change", async () => {
    const { shell } = await openApp();
    const field = searchField();
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: "さk" }, isComposing: true });
    shell.calls.length = 0;
    await enable(shell, false, ["learner"]);
    await waitFor(() => expect(headwords()).not.toContain("serene"));
    expect(shell.sent("suggest").map(({ query }) => query)).toEqual([""]);
    expect(field.value).toBe("さk");
  });

  it("a Dictionary that was ready before this window knew the Library is not missed", async () => {
    let known: () => void = () => {};
    const { shell } = await openApp({ dictionaries: [], commands: { library: () => new Promise((resolve) => (known = () => resolve(shell.kept.library))) } });
    expect(headwords()).toEqual([]);
    const asked = shell.sent("suggest").length;
    known();
    await waitFor(() => expect(shell.sent("suggest").length).toBeGreaterThan(asked));
  });
});

describe("History", () => {
  it("lists committed Lookups newest first, not what was only typed or browsed past", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    await user.type(searchField(), "serene{ArrowDown}");
    await user.clear(searchField());
    await user.type(searchField(), "server{Enter}");
    await pageOf("server");
    await user.click(tab("History"));
    await waitFor(() => expect(headwords()).toEqual(["server", "serve"]));
  });

  it("moves with ↑ and ↓ and chooses with Enter, keeping its place as the word goes to the top", async () => {
    const { user, shell } = await openApp({ history: ["serve", "serene", "server"] });
    await user.click(tab("History"));
    await user.click(searchField());
    await user.keyboard("{ArrowDown}{ArrowDown}");
    await pageOf("serene");
    expect(currentHeadword()).toBe("serene");
    expect(searchField().value).toBe("");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(shell.kept.history).toEqual(["serene", "serve", "server"]));
    await waitFor(() => expect(headwords()).toEqual(["serene", "serve", "server"]));
    expect(currentHeadword()).toBe("serene");
    expect(searchField().value).toBe("serene");
  });

  it("is cleared at once, and Undo brings it back", async () => {
    const { user } = await openApp({ history: ["serve", "serene"] });
    await user.click(tab("History"));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await screen.findByText("No lookups yet");
    expect(said()).toBe("History cleared.");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(headwords()).toEqual(["serve", "serene"]));
    expect(said()).toBeNull();
  });

  it("forgets one word, by its × or by Shift+Delete, and takes that back too", async () => {
    const { user } = await openApp({ history: ["serve", "serene", "server"] });
    await user.click(tab("History"));
    await user.click(screen.getByTitle("Remove serene from History"));
    await waitFor(() => expect(headwords()).toEqual(["serve", "server"]));
    await user.click(searchField());
    await user.keyboard("{ArrowDown}{Shift>}{Delete}{/Shift}");
    await waitFor(() => expect(headwords()).toEqual(["server"]));
    expect(said()).toBe("Removed “serve” from History.");
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(headwords()).toEqual(["serve", "server"]));
  });

  it("typing goes back to the suggestions", async () => {
    const { user } = await openApp({ history: ["さくら"] });
    await user.click(tab("History"));
    await user.type(searchField(), "serve");
    await waitFor(() => expect(headwords()[0]).toBe("serve"));
    expect(tab("Suggestions").getAttribute("aria-pressed")).toBe("true");
  });

  it("is offered on the empty page", async () => {
    const { user } = await openApp({ history: ["serene"] });
    await user.click(within(screen.getByRole("region", { name: "Recent lookups" })).getByRole("button", { name: "serene" }));
    await pageOf("serene");
  });

  it("says when it cannot be read or written, and words are still looked up", async () => {
    const { user, shell } = await openApp({ commands: { history: () => Promise.reject("history.json is locked") } });
    await waitFor(() => expect(said()).toBe("That did not work: history.json is locked"));
    shell.refuse("change_history", "the disk is full");
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    await waitFor(() => expect(said()).toBe("That did not work: the disk is full"));
  });
});

describe("a narrow window's overlay", () => {
  const open = () => column().hasAttribute("data-open");

  it("opens and closes with the band's toggle, and while the reader types", async () => {
    const { user } = await openApp();
    const toggle = screen.getByRole("button", { name: "Show or hide the headword column" });
    await user.click(toggle);
    expect([open(), toggle.getAttribute("aria-expanded")]).toEqual([true, "true"]);
    await user.click(toggle);
    expect(open()).toBe(false);
    await user.type(searchField(), "serv");
    expect(open()).toBe(true);
    await user.keyboard("{Enter}");
    await pageOf("serve");
    expect(open()).toBe(false);
  });

  it("stays under the pointer: a click anywhere in it leaves the caret in the search field", async () => {
    const { user } = await openApp({ history: ["serve"] });
    const column = () => document.getElementById("headword-column")!;
    await user.type(searchField(), "ser");
    expect(column().dataset.open).toBe("true");
    await user.click(screen.getByRole("button", { name: "History" }));
    expect(document.activeElement).toBe(searchField());
    expect(column().dataset.open).toBe("true");
    expect(headwords()).toEqual(["serve"]);
  });

  it("Esc puts it away and leaves the text", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serv{Escape}");
    expect(open()).toBe(false);
    expect(searchField().value).toBe("serv");
  });
});
