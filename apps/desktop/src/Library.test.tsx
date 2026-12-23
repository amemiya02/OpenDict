import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { openApp, pageOf, said, searchField } from "./test/interface";
import { CIDIAN, KOKUGO, LEARNER, type FakeDictionary, type FakeShellOptions } from "./test/shell";
import type { Dictionary, Group, Library, OpenFailure } from "./lib/ipc";

const EXAM: Group = { id: "exam", name: "Exam", dictionaries: ["cidian", "learner"] };

async function openLibrary(options: FakeShellOptions = {}) {
  const opened = await openApp(options);
  await opened.user.click(screen.getByRole("button", { name: "Library" }));
  await pageOf("Library");
  return opened;
}

/** The titles in a list of Dictionaries, in order. */
const titles = (list = "Dictionaries") => within(screen.getByRole("list", { name: list })).getAllByRole("listitem").map((row) => row.querySelector("b:not([aria-hidden])")!.textContent);
const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const order = (library: Library) => library.dictionaries.map((dictionary) => dictionary.id);

describe("the Library", () => {
  it("lists each Dictionary with its name, Entry count and size, in Library order", async () => {
    await openLibrary();
    expect(titles()).toEqual([LEARNER.title, KOKUGO.title, CIDIAN.title]);
    const [first] = within(screen.getByRole("list", { name: "Dictionaries" })).getAllByRole("listitem");
    expect(first!.textContent).toBe("LLearner's Dictionary538 MB");
    screen.getByText("3 dictionaries", { selector: "header *" });
  });

  it("takes the focus when it opens, and Esc goes back to the page and the search field", async () => {
    const { user } = await openLibrary();
    expect(document.activeElement).toBe(await pageOf("Library"));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("heading", { name: "【Library】" })).toBeNull();
    expect(document.activeElement).toBe(searchField());
  });

  it("without Dictionaries says how to add a Library Folder, and shows the ones found", async () => {
    let chosen: string | null = null;
    const { user, shell } = await openApp({ dictionaries: [], library: { folders: [] }, commands: { choose_folder: () => chosen } });
    screen.getByText("No dictionaries yet.");
    await user.click(screen.getByRole("button", { name: "Add folder…" }));
    screen.getByText("No dictionaries yet."); // the reader closed the dialog
    expect(shell.sent("add_library_folder")).toEqual([]);
    chosen = "/books";
    await user.click(screen.getByRole("button", { name: "Add folder…" }));
    await pageOf("Library");
    screen.getByText("/books");
  });

  it("says that it scans while it does, not while the reader is choosing a folder, and takes changes meanwhile", async () => {
    let choose = (path: string): void => void path;
    const { user, shell } = await openLibrary({ commands: { choose_folder: () => new Promise((resolve) => (choose = resolve)) } });
    await user.click(screen.getByRole("checkbox", { name: `Enable ${LEARNER.title}` }));
    await waitFor(() => expect(said()).toBe(`${LEARNER.title} disabled.`));
    const release = shell.hold("add_library_folder");
    await user.click(screen.getByRole("button", { name: "Add folder…" }));
    expect(screen.queryByText("Scanning…")).toBeNull();
    await act(async () => choose("/more"));
    expect(screen.getAllByText("Scanning…").length).toBeGreaterThan(0);
    expect(said()).toBe(`${LEARNER.title} disabled.`); // a scan is not undone, so the offer stands
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(shell.kept.library.dictionaries[0]!.enabled).toBe(true));
    await release();
    expect(screen.queryByText("Scanning…")).toBeNull();
    screen.getByText("/more");
  });

  it("opens as soon as a folder is chosen, and leaves the reader alone when it has been scanned", async () => {
    const { user, shell } = await openApp({ dictionaries: [], commands: { choose_folder: () => "/books" } });
    const release = shell.hold("add_library_folder");
    await user.click(screen.getByRole("button", { name: "Add folder…" }));
    await pageOf("Library");
    await user.type(searchField(), "serv");
    await release();
    await user.keyboard("er");
    expect(searchField().value).toBe("server");
    expect(screen.queryByRole("heading", { name: "【Library】" })).toBeNull();
  });

  it("says that it is still being opened, not that there is nothing in it", async () => {
    let open: () => void = () => {};
    const { user, shell } = await openApp({ history: ["serve"], commands: { library: () => new Promise((resolve) => (open = () => resolve(shell.kept.library))) } });
    screen.getByText("Opening the Library…");
    screen.getByRole("button", { name: "serve" }); // what is there already
    expect(screen.queryByText("No dictionaries yet.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Library" }));
    screen.getByText("Opening the Library…");
    open();
    await pageOf("Library");
  });

  it("says why nothing answers, instead of blaming the word", async () => {
    const { user, shell } = await openApp({ dictionaries: [] });
    await user.type(searchField(), "serve");
    screen.getByText("No dictionaries yet.");
    screen.getByRole("button", { name: "Add folder…" });
    expect(screen.queryByText(/Nothing found/)).toBeNull();

    const notYet: Dictionary = { id: "learner", title: LEARNER.title!, path: "/library/learner.mdx", entryCount: 5, size: 1, enabled: true, index: { state: "pending" } };
    const indexing = { dictionaryId: "learner", title: LEARNER.title!, done: 1, total: 5, waiting: 0 };
    await shell.emit("library", { ...shell.kept.library, dictionaries: [notYet], indexing });
    await screen.findByText(/being indexed, once/);
    await shell.emit("library", { ...shell.kept.library, dictionaries: [notYet], indexing: null });
    await screen.findByText("1 dictionary is not indexed yet.");
    await shell.emit("library", { ...shell.kept.library, dictionaries: [{ ...notYet, enabled: false, index: { state: "ready" } }] });
    await screen.findByText(/No dictionary answers here/);
    await user.click(within(screen.getByRole("main")).getByRole("button", { name: "Library" }));
    await pageOf("Library");
  });

  it("enables and disables a Dictionary, and takes that back", async () => {
    const { user, shell } = await openLibrary();
    await user.click(box(`Enable ${KOKUGO.title}`));
    await waitFor(() => expect(box(`Enable ${KOKUGO.title}`).checked).toBe(false));
    expect(said()).toBe(`${KOKUGO.title} disabled.`);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(box(`Enable ${KOKUGO.title}`).checked).toBe(true));
    expect(shell.changes("library")).toEqual([{ kind: "enable", ids: ["kokugo"], enabled: false }, { kind: "undo" }]);
  });

  it("ticks a run with Shift and all with the box in the head", async () => {
    const { user, shell } = await openLibrary();
    await user.click(box(`Enable ${LEARNER.title}`));
    await waitFor(() => expect(box("Enable all dictionaries shown").indeterminate).toBe(true));
    await user.keyboard("{Shift>}");
    await user.click(box(`Enable ${CIDIAN.title}`));
    await user.keyboard("{/Shift}");
    await waitFor(() => expect(shell.kept.library.dictionaries.map((d) => d.enabled)).toEqual([false, false, false]));
    expect(shell.changes("library").at(-1)).toEqual({ kind: "enable", ids: ["kokugo", "cidian"], enabled: false }); // only the ones it changes
    await user.click(box("Enable all dictionaries shown"));
    await waitFor(() => expect(shell.kept.library.dictionaries.every((d) => d.enabled)).toBe(true));
  });

  it("filters a long list, ticking only what it shows, and Esc clears the filter first", async () => {
    const many = Array.from({ length: 14 }, (_, i): FakeDictionary => ({ id: `d${i}`, title: i % 2 ? `Odd ${i}` : `Even ${i}`, words: ["a"] }));
    const { user, shell } = await openLibrary({ dictionaries: many });
    await user.type(screen.getByRole("searchbox", { name: "Filter dictionaries" }), "odd");
    expect(titles()).toHaveLength(7);
    await user.click(box("Enable all dictionaries shown"));
    await waitFor(() => expect(shell.kept.library.dictionaries.filter((d) => d.enabled)).toHaveLength(7));
    expect(shell.kept.library.dictionaries.filter((d) => d.enabled).every((d) => d.title.startsWith("Even"))).toBe(true);
    await user.type(screen.getByRole("searchbox", { name: "Filter dictionaries" }), "{Escape}");
    expect(titles()).toHaveLength(14);
    await pageOf("Library"); // still here
  });

  it("removes a Library Folder and says its Dictionaries' places are kept", async () => {
    const { user } = await openLibrary();
    await user.click(screen.getByRole("button", { name: "Remove /library" }));
    await waitFor(() => expect(said()).toMatch(/^Removed \/library from the Library\./));
    expect(screen.queryByText("/library")).toBeNull();
  });

  it("says what in the Library Folders could not be read", async () => {
    await openLibrary({
      library: {
        folders: [
          { path: "/library", dictionaryCount: 3, unreadable: ["/library/locked"], problem: null },
          { path: "/gone", dictionaryCount: 0, unreadable: [], problem: "not found" },
        ],
      },
    });
    screen.getByText("This subfolder cannot be read: /library/locked");
    screen.getByText("Cannot be read: not found");
  });

  it("shows how far indexing is, stops it, and starts it again", async () => {
    const { user, shell } = await openLibrary();
    await shell.emit("library", { ...shell.kept.library, indexing: { dictionaryId: "learner", title: LEARNER.title, done: 30, total: 120, waiting: 1 } });
    const [bar] = screen.getAllByRole<HTMLProgressElement>("progressbar", { name: `Indexing ${LEARNER.title}` });
    expect([bar!.value, bar!.max]).toEqual([30, 120]);
    await user.click(screen.getByRole("button", { name: "Stop indexing" }));
    expect(shell.sent("cancel_indexing")).toHaveLength(1);
    const pending = structuredClone(shell.kept.library);
    pending.dictionaries[0]!.index = { state: "pending" };
    pending.dictionaries[1]!.index = { state: "failed", detail: "the disk is full" };
    await shell.emit("library", pending);
    screen.getByText("1 dictionary is not indexed yet.");
    screen.getByText("Not indexed yet");
    screen.getByText("Could not be indexed: the disk is full");
    await user.click(screen.getByRole("button", { name: "Index now" }));
    expect(shell.sent("index_library")).toHaveLength(1);
  });

  it("answers to quick changes land in the order they were made", async () => {
    const { user, shell } = await openLibrary();
    const release = shell.hold("change_library", ({ change }) => (change as { ids: string[] }).ids?.[0] === "learner");
    await user.click(box(`Enable ${LEARNER.title}`));
    await user.click(box(`Enable ${CIDIAN.title}`));
    expect(shell.changes("library")).toHaveLength(1); // the second waits for the first
    await release();
    await waitFor(() => expect(shell.changes("library")).toHaveLength(2));
    await waitFor(() => expect([box(`Enable ${LEARNER.title}`).checked, box(`Enable ${CIDIAN.title}`).checked]).toEqual([false, false]));
  });

  it("a first Library that arrives late does not replace a newer one", async () => {
    let answer: (library: Library) => void = () => {};
    const { shell } = await openApp({ commands: { library: () => new Promise((resolve) => (answer = resolve)) } });
    const old = structuredClone(shell.kept.library);
    await shell.emit("library", { ...old, dictionaries: old.dictionaries.slice(0, 1) });
    await screen.findByRole("button", { name: "1 dictionary" });
    answer(old);
    await new Promise((resolve) => setTimeout(resolve, 10));
    screen.getByRole("button", { name: "1 dictionary" });
  });
});

describe("putting Dictionaries in order", () => {
  const grip = (title: string) => screen.getByRole("button", { name: `Move ${title}` });

  it("moves one with ↑, ↓, Home and End on its grip, keeping the focus there", async () => {
    const { user, shell } = await openLibrary();
    grip(LEARNER.title!).focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(order(shell.kept.library)).toEqual(["kokugo", "learner", "cidian"]));
    expect(document.activeElement).toBe(grip(LEARNER.title!));
    await user.keyboard("{End}");
    await waitFor(() => expect(order(shell.kept.library)).toEqual(["kokugo", "cidian", "learner"]));
    await user.keyboard("{ArrowDown}"); // already last
    await user.keyboard("{Home}");
    await waitFor(() => expect(order(shell.kept.library)).toEqual(["learner", "kokugo", "cidian"]));
    expect(shell.changes("library")).toHaveLength(3);
    expect(said()).toBe(`${LEARNER.title} moved.`);
  });

  /** Rows 34px high from the top of the window, as jsdom has no layout. */
  function layOut() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const row = [...document.querySelectorAll("[data-row]")].indexOf(this);
      return row < 0 ? new DOMRect(0, 0, 800, 600) : new DOMRect(0, row * 34, 800, 34);
    });
  }
  const drop = () => document.querySelector<HTMLElement>("[data-drop]");

  it("leaves the list where it is scrolled to, whatever that does to the page behind it", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    await user.click(screen.getByRole("button", { name: /^Library/ }));
    await pageOf("Library");
    const page = screen.getByRole("main");
    page.scrollTop = 400;
    const lookedUp = shell.sent("look_up").length;
    screen.getAllByRole("button", { name: /^Move / })[0]!.focus();
    await user.keyboard("{End}");
    await waitFor(() => expect(shell.sent("look_up").length).toBeGreaterThan(lookedUp));
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    expect(page.scrollTop).toBe(400);
  });

  it("drags one to where a rule shows it would go", async () => {
    const { shell } = await openLibrary();
    layOut();
    const held = grip(LEARNER.title!);
    fireEvent.pointerDown(held, { button: 0, pointerId: 1, clientY: 10 });
    fireEvent.pointerMove(held, { pointerId: 1, clientY: 34 + 20 });
    expect([drop()!.dataset.row, drop()!.dataset.drop]).toEqual(["cidian", "before"]);
    fireEvent.pointerMove(held, { pointerId: 1, clientY: 200 });
    expect([drop()!.dataset.row, drop()!.dataset.drop]).toEqual(["cidian", "after"]);
    fireEvent.pointerUp(held, { pointerId: 1, clientY: 200 });
    await waitFor(() => expect(order(shell.kept.library)).toEqual(["kokugo", "cidian", "learner"]));
    expect(drop()).toBeNull();
    vi.restoreAllMocks();
  });

  it("leaves it where it was on Esc, on a drop in its own place, and on a mere click", async () => {
    const { shell } = await openLibrary();
    layOut();
    const held = grip(KOKUGO.title!);
    fireEvent.pointerDown(held, { button: 0, pointerId: 1, clientY: 40 });
    fireEvent.pointerMove(held, { pointerId: 1, clientY: 5 });
    fireEvent.keyDown(held, { key: "Escape" });
    fireEvent.pointerUp(held, { pointerId: 1, clientY: 5 });
    await pageOf("Library"); // Esc went no further

    fireEvent.pointerDown(held, { button: 0, pointerId: 2, clientY: 40 });
    fireEvent.pointerMove(held, { pointerId: 2, clientY: 60 });
    fireEvent.pointerUp(held, { pointerId: 2, clientY: 60 });
    fireEvent.pointerDown(held, { button: 0, pointerId: 3, clientY: 40 });
    fireEvent.pointerUp(held, { pointerId: 3, clientY: 40 });
    expect(shell.changes("library")).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe("Groups", () => {
  it("are made in the Library with a name of their own, and filled by ticking", async () => {
    const { user, shell } = await openLibrary({ library: { groups: [EXAM] } });
    await user.click(screen.getByRole("button", { name: "New Group…" }));
    await user.type(screen.getByRole("textbox", { name: "Group name" }), "Exam");
    screen.getByText("Another Group already has this name.");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create" }).disabled).toBe(true);
    await user.clear(screen.getByRole("textbox", { name: "Group name" }));
    await user.type(screen.getByRole("textbox", { name: "Group name" }), "Daily{Enter}");
    expect((await screen.findByRole("button", { name: "Daily0" })).getAttribute("aria-pressed")).toBe("true");
    screen.getByText(/^No dictionaries in it yet/);
    await user.click(box(`${KOKUGO.title} is in Group Daily`));
    await waitFor(() => expect(titles("Daily")).toEqual([KOKUGO.title]));
    expect(titles("Not in this Group")).toEqual([LEARNER.title, CIDIAN.title]);
    expect(shell.kept.library.groups[1]!.dictionaries).toEqual(["kokugo"]);
  });

  it("keep an order of their own", async () => {
    const { user, shell } = await openLibrary({ library: { groups: [EXAM] } });
    await user.click(screen.getByRole("button", { name: "Exam2" }));
    expect(titles("Exam")).toEqual([CIDIAN.title, LEARNER.title]);
    screen.getByRole("button", { name: `Move ${LEARNER.title}` }).focus();
    await user.keyboard("{ArrowUp}");
    await waitFor(() => expect(titles("Exam")).toEqual([LEARNER.title, CIDIAN.title]));
    expect(order(shell.kept.library)).toEqual(["learner", "kokugo", "cidian"]);
  });

  it("are renamed and deleted; a deleted one comes back", async () => {
    const { user, shell } = await openLibrary({ library: { groups: [EXAM] } });
    await user.click(screen.getByRole("button", { name: "Exam2" }));
    await user.click(screen.getByRole("button", { name: "Rename" }));
    await user.keyboard("JLPT{Enter}");
    await screen.findByRole("button", { name: "JLPT2" });
    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(said()).toBe("Group “JLPT” deleted. Its dictionaries stay in the Library."));
    expect(screen.getByRole("button", { name: "All dictionaries3" }).getAttribute("aria-pressed")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("button", { name: "JLPT2" });
    expect(shell.kept.library.groups[0]!.dictionaries).toEqual(EXAM.dictionaries);
  });

  it("say when a Dictionary of theirs is off in the Library", async () => {
    const { user } = await openLibrary({ dictionaries: [{ ...LEARNER, enabled: false }, KOKUGO, CIDIAN], library: { groups: [EXAM] } });
    await user.click(screen.getByRole("button", { name: "Exam2" }));
    screen.getByText(/^Off in “All dictionaries”/);
  });
});

describe("the Current Group", () => {
  const switcher = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Current Group" });

  it("is offered in the cover band only once there are Groups", async () => {
    await openApp();
    expect(screen.queryByRole("combobox", { name: "Current Group" })).toBeNull();
  });

  it("is switched there, and the word on the page is looked up in it", async () => {
    const { user } = await openApp({ library: { groups: [EXAM] } });
    await user.type(searchField(), "serve{Enter}");
    await screen.findByText("in 3 of 3 dictionaries");
    await user.selectOptions(switcher(), "Exam");
    await screen.findByText("in 2 of 2 dictionaries");
    expect(screen.getAllByRole("region").map((section) => section.getAttribute("aria-label"))).toEqual([CIDIAN.title, LEARNER.title]);
  });

  it("that lacks the word points to where it is, and goes there", async () => {
    const { user, shell } = await openApp({ library: { groups: [EXAM], currentGroup: "exam" } });
    await user.type(searchField(), "さくら{Enter}");
    await user.click(await screen.findByRole("button", { name: "“さくら” is in Group “All dictionaries”" }));
    await screen.findByText("in 1 of 3 dictionaries");
    await pageOf("さくら");
    expect(shell.kept.library.currentGroup).toBeNull();
    // Enter had looked it up already; going on to it is no second Lookup of another word.
    expect(shell.kept.history).toEqual(["さくら"]);
  });
});

describe("files that could not be opened", () => {
  const locked: OpenFailure = { path: "/library/locked.mdx", reason: { kind: "needsRegistrationCode" } };
  const CODE = "0123-4567 89ab cdef 0123 4567 89ab cdef";

  it("are listed with a plain reason, and counted where the page starts", async () => {
    await openLibrary({
      library: {
        failures: [
          { path: "/library/notes.mdx", reason: { kind: "notADictionary" } },
          { path: "/library/old.mdx", reason: { kind: "unsupportedVersion", detail: "0.9" } },
          { path: "/library/cut.mdx", reason: { kind: "damaged" } },
          { path: "/library/kept.mdx", reason: { kind: "wrongRegistrationCode" } },
        ],
      },
    });
    screen.getByRole("link", { name: "4 files could not be opened" });
    screen.getByText("Not a dictionary file.");
    screen.getByText("Format version 0.9 is not supported yet.");
    screen.getByText("The file is damaged.");
    screen.getByText("The registration code kept for it no longer unlocks it.");
    screen.getByRole("button", { name: "Enter the registration code for /library/kept.mdx" });
  });

  async function openForm(register: (args: Record<string, unknown>) => unknown) {
    const opened = await openLibrary({ library: { failures: [locked] }, commands: { register_dictionary: register } });
    await opened.user.click(screen.getByRole("button", { name: "Enter the registration code for /library/locked.mdx" }));
    await opened.user.type(screen.getByRole("textbox", { name: "E-mail" }), "reader@example.com");
    return opened;
  }

  it("are unlocked with the code and e-mail", async () => {
    const { user, shell } = await openForm(() => ({
      ...shell.kept.library,
      failures: [],
      dictionaries: [...shell.kept.library.dictionaries, { ...shell.kept.library.dictionaries[0]!, id: "locked", title: "Locked", path: locked.path }],
    }));
    await user.type(screen.getByRole("textbox", { name: "Registration code" }), `${CODE}{Enter}`);
    await waitFor(() => expect(said()).toBe("Locked is unlocked."));
    expect(shell.sent("register_dictionary")).toEqual([{ path: locked.path, email: "reader@example.com", code: CODE }]);
    expect(titles()).toContain("Locked");
  });

  it("say beside the form why a code was not accepted, and keep what was typed", async () => {
    let error: object = { kind: "wrongCode" };
    const { user, shell } = await openForm(() => Promise.reject(error));
    const code = screen.getByRole<HTMLInputElement>("textbox", { name: "Registration code" });
    await user.type(code, "123{Enter}");
    expect(screen.getByRole("alert").textContent).toMatch(/^A registration code is 32 characters/);
    expect(shell.sent("register_dictionary")).toEqual([]);
    await user.clear(code);
    await user.type(code, `${CODE}{Enter}`);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/^This registration code and e-mail do not unlock/));
    expect(code.value).toBe(CODE);
    error = { kind: "codeNeeded" };
    await user.clear(code);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/does not carry its code/));
    expect(said()).toBeNull();
  });
});
