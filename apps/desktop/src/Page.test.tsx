import { describe, expect, it, vi } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import { frameOf, headwords, openApp, pageOf, postFromFrame, said, sayFromFrame, searchField } from "./test/interface";
import { CIDIAN, KOKUGO, LEARNER, type FakeDictionary } from "./test/shell";

describe("the page of a word", () => {
  it("heads it with the headword, its pronunciation and how many Dictionaries answered, one section each in Library order", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serendipity{Enter}");
    await pageOf("serendipity");
    screen.getByText("/ˌserənˈdɪpəti/");
    screen.getByText("in 2 of 3 dictionaries");
    const sections = screen.getAllByRole("region").map((section) => section.getAttribute("aria-label"));
    expect(sections).toEqual([LEARNER.title, KOKUGO.title]);
  });

  it("loads each Entry into a frame that may run scripts but stays on an opaque origin", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve");
    await pageOf("serve");
    for (const { title } of [LEARNER, KOKUGO, CIDIAN]) {
      const frame = frameOf(title!);
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      expect(frame.src).toMatch(/^http:\/\/odentry\.localhost\//);
    }
  });

  it("sizes a frame to the height its own document reports, ignoring impossible ones", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serene");
    await pageOf("serene");
    const frame = () => frameOf(LEARNER.title!);
    sayFromFrame(LEARNER.title!, { opendict: "size", height: 321.4 });
    expect(frame().style.height).toBe("322px");
    sayFromFrame(LEARNER.title!, { opendict: "size", height: Infinity });
    sayFromFrame(LEARNER.title!, { opendict: "size", height: "900" });
    expect(frame().style.height).toBe("322px");
  });

  it("gives an Entry shown again the room it had, so the page does not jump", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "server{Enter}");
    await pageOf("server");
    sayFromFrame(LEARNER.title!, { opendict: "size", height: 777 });
    await user.clear(searchField());
    await user.type(searchField(), "serene{Enter}");
    await pageOf("serene");
    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await pageOf("server");
    expect(frameOf(LEARNER.title!).style.height).toBe("777px");
  });

  it("loads the first Entries at once and the rest once the reader stays", async () => {
    const many = Array.from({ length: 8 }, (_, i): FakeDictionary => ({ id: `d${i}`, title: `Dictionary ${i}`, words: ["serve"] }));
    const { user } = await openApp({ dictionaries: many });
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    try {
      await user.type(searchField(), "serve");
      await pageOf("serve");
      expect(screen.getAllByTitle(/^Entry from/)).toHaveLength(3);
      expect(screen.getAllByRole("region")).toHaveLength(8);
      await waitFor(() => expect(screen.getAllByTitle(/^Entry from/)).toHaveLength(8));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("folds a section away, keeping its Entry loaded, and unfolds it again", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const section = screen.getByRole("region", { name: KOKUGO.title });
    const frame = frameOf(KOKUGO.title!);
    await user.click(within(section).getByRole("button", { name: "Collapse" }));
    expect(frame.closest("[hidden]")).toBeTruthy();
    await user.click(within(section).getByRole("button", { name: "Expand" }));
    expect(frame.closest("[hidden]")).toBeNull();
    expect(frameOf(KOKUGO.title!)).toBe(frame);
  });

  it("lets one Dictionary onto the network from its section, reloading only its frame", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const [allowed, other] = [frameOf(LEARNER.title!), frameOf(KOKUGO.title!)];
    const button = () => within(screen.getByRole("region", { name: LEARNER.title })).getByRole("button", { name: "Allow network access" });
    expect(button().getAttribute("aria-pressed")).toBe("false");
    await user.click(button());
    await waitFor(() => expect(button().getAttribute("aria-pressed")).toBe("true"));
    expect(shell.sent("set_allow_network")).toEqual([{ dictionaryId: "learner", allow: true }]);
    expect(frameOf(LEARNER.title!)).not.toBe(allowed);
    expect(frameOf(KOKUGO.title!)).toBe(other);
  });

  it("names the Dictionaries that could not be read beside the ones that answered", async () => {
    const entry = { dictionaryId: "learner", dictionaryTitle: "Learner's Dictionary", src: "http://odentry.localhost/learner/?headword=serve", sound: null, pronunciation: null, allowNetwork: false, asAuthored: false };
    const { user } = await openApp({
      commands: { look_up: () => ({ entries: [entry], failures: [{ dictionaryTitle: "Damaged Dictionary", reason: "damaged MDict file" }] }) },
    });
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    frameOf("Learner's Dictionary");
    screen.getByText("Damaged Dictionary could not be read: damaged MDict file");
  });

  it("asks again when other Dictionaries answer, keeping the word on the page", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const library = structuredClone(shell.kept.library);
    library.dictionaries[0]!.enabled = false;
    shell.kept.library = library;
    await shell.emit("library", library);
    await screen.findByText("in 2 of 2 dictionaries");
    expect(screen.queryByTitle(`Entry from ${LEARNER.title}`)).toBeNull();
    await pageOf("serve");
  });

  it("keeps where the reader was when it does: the scroll, the folds and the frames that stay", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const section = (title: string) => within(screen.getByRole("region", { name: title }));
    await user.click(section(CIDIAN.title!).getByRole("button", { name: "Collapse" }));
    const frame = frameOf(KOKUGO.title!);
    const page = screen.getByRole("main");
    page.scrollTop = 400;
    const library = structuredClone(shell.kept.library);
    library.dictionaries[0]!.enabled = false;
    shell.kept.library = library;
    await shell.emit("library", library);
    await screen.findByText("in 2 of 2 dictionaries");
    expect(page.scrollTop).toBe(400);
    expect(frameOf(KOKUGO.title!)).toBe(frame);
    section(CIDIAN.title!).getByRole("button", { name: "Expand" });
  });

  it("still hears every Entry when they are put in another order", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const titles = () => screen.getAllByRole("region").map((section) => section.getAttribute("aria-label")!);
    const before = titles();
    for (const title of before) sayFromFrame(title, { opendict: "size", height: 300 });
    const library = structuredClone(shell.kept.library);
    library.dictionaries.reverse();
    shell.kept.library = library;
    await shell.emit("library", library);
    await waitFor(() => expect(titles()).toEqual(before.toReversed()));
    for (const title of before) {
      sayFromFrame(title, { opendict: "size", height: 456 });
      expect(frameOf(title).style.height).toBe("456px");
    }
  });

  it("keeps the page while indexing only reports how far it is", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const before = shell.sent("look_up").length;
    await shell.emit("library", { ...shell.kept.library, indexing: { dictionaryId: "x", title: "X", done: 5, total: 10, waiting: 2 } });
    await screen.findByText(/Indexing X · 50% · 2 more waiting/);
    expect(shell.sent("look_up")).toHaveLength(before);
  });
});

describe("the thumb index", () => {
  it("has a notch per answering Dictionary, in page order, and says how many had nothing", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serendipity{Enter}");
    await pageOf("serendipity");
    const index = screen.getByRole("navigation", { name: "Jump to dictionary" });
    expect(within(index).getAllByRole("link").map((notch) => [notch.getAttribute("aria-label"), notch.querySelector("b")!.textContent])).toEqual([
      [LEARNER.title, "L"],
      [KOKUGO.title, "サ"],
    ]);
    within(index).getByText("1 without an entry");
  });

  it("goes to a Dictionary by its notch, by Alt and a digit, and to its neighbours by Alt+↑ and Alt+↓", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const scrolled = vi.fn(function (this: Element) {
      return this.getAttribute("aria-label");
    });
    Element.prototype.scrollIntoView = scrolled;
    const at = () => screen.getAllByRole("link").findIndex((notch) => notch.getAttribute("aria-current") === "true");
    const gone = () => (document.activeElement as HTMLElement).getAttribute("aria-label");

    await user.click(screen.getByRole("link", { name: CIDIAN.title }));
    expect([at(), gone()]).toEqual([2, CIDIAN.title]);
    await user.keyboard("{Alt>}1{/Alt}");
    expect([at(), gone()]).toEqual([0, LEARNER.title]);
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect([at(), gone()]).toEqual([1, KOKUGO.title]);
    await user.keyboard("{Alt>}{ArrowDown}{ArrowDown}{/Alt}");
    expect(at()).toBe(2); // the last one is the last
    await user.keyboard("{Alt>}{ArrowUp}{/Alt}");
    expect(at()).toBe(1);
    expect(scrolled).toHaveBeenCalledTimes(6);
  });
});

describe("a miss", () => {
  it("says so, suggests a pattern and lists the headwords that follow", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serx{Enter}");
    await pageOf("serx");
    screen.getByText("Nothing found for “serx”.");
    const next = screen.getByRole("region", { name: "Next in the headword index" });
    expect(within(next).getAllByRole("button").map((word) => word.textContent)).toEqual(["さくら", "たべる", "词典"]);

    await user.click(screen.getByRole("button", { name: "Try se*" }));
    await pageOf("serendipitous");
    expect(searchField().value).toBe("se*");
    expect(headwords()).toEqual(["serendipitous", "serendipity", "serene", "serve", "server"]);
  });

  it("goes to a word the reader picks from the ones that follow", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serx{Enter}");
    await user.click(await screen.findByRole("button", { name: "さくら" }));
    await pageOf("さくら");
  });

  it("says when a Lookup failed, and works again after", async () => {
    const { user, shell } = await openApp();
    shell.refuse("look_up", "the index is gone");
    await user.type(searchField(), "serve");
    await screen.findByText("The lookup failed: the index is gone");
    shell.refuse("look_up");
    await user.type(searchField(), "r");
    await pageOf("server");
  });
});

describe("links and audio in an Entry", () => {
  async function open(word: string) {
    const opened = await openApp();
    await opened.user.type(searchField(), `${word}{Enter}`);
    await pageOf(word);
    opened.shell.calls.length = 0;
    return opened;
  }

  it("an entry:// link looks its headword up, joins History and is a step for Back", async () => {
    const { user, shell } = await open("serendipity");
    sayFromFrame(LEARNER.title!, { opendict: "link", href: "entry://serendipitous" });
    await pageOf("serendipitous");
    expect(searchField().value).toBe("serendipitous");
    await waitFor(() => expect(shell.kept.history).toEqual(["serendipitous", "serendipity"]));
    await user.click(screen.getByRole("button", { name: "Back" }));
    await pageOf("serendipity");
    await user.click(screen.getByRole("button", { name: "Forward" }));
    await pageOf("serendipitous");
    expect(shell.changes("history")).toEqual([{ kind: "record", headword: "serendipitous" }]); // retracing records nothing
  });

  it("hands the keyboard to the new page when the frame it was in is gone", async () => {
    await open("serendipity");
    sayFromFrame(LEARNER.title!, { opendict: "link", href: "entry://serendipitous" });
    const head = await pageOf("serendipitous");
    await waitFor(() => expect(document.activeElement).toBe(head));
  });

  it("ignores what is not a link to a headword", async () => {
    const { shell } = await open("serendipity");
    sayFromFrame(LEARNER.title!, { opendict: "link", href: 42 });
    sayFromFrame(LEARNER.title!, { opendict: "link", href: "https://example.com/" });
    sayFromFrame(LEARNER.title!, { opendict: "look_up", headword: "serendipitous" });
    expect(shell.sent("look_up")).toEqual([]);
  });

  it("takes the webview's word, not the frame's, for what the reader did", async () => {
    const { shell } = await open("serendipity");
    const palette = { opendict: "key", key: "k", code: "KeyK", altKey: false, ctrlKey: true, metaKey: false, shiftKey: false };
    const all = (focused: boolean) => {
      for (const message of [{ opendict: "link", href: "entry://serendipitous" }, palette]) sayFromFrame(LEARNER.title!, message, focused);
    };
    const elsewhere = screen.getByRole("button", { name: "Pronounce" });
    act(() => elsewhere.focus());
    all(false);
    sayFromFrame(LEARNER.title!, { opendict: "escape" }, false);
    expect(document.activeElement).toBe(elsewhere);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { userActivation: { isActive: false } }));
    all(true); // the reader is there, but did nothing
    vi.unstubAllGlobals();
    expect(shell.sent("look_up")).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    sayFromFrame(LEARNER.title!, palette);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("hears the app's own script in a frame, never what a Dictionary's script makes up", async () => {
    const { shell } = await open("serendipity");
    const link = { opendict: "link", href: "entry://serendipitous" };
    const port = () => ({ onmessage: null, close: () => {} });
    // A port from another window is not the frame's, and the frame's own is still awaited.
    const others = [port(), port()] as const;
    postFromFrame(LEARNER.title!, { opendict: "port" }, { port: others[0], source: window });
    postFromFrame(LEARNER.title!, { opendict: "port" }, { port: others[1], source: null });
    sayFromFrame(LEARNER.title!, { opendict: "size", height: 300 });
    // The reader's focus is in the frame now. A script there talks to the window, or offers a port of its own.
    const made = port();
    postFromFrame(LEARNER.title!, { opendict: "port" }, { port: made });
    postFromFrame(LEARNER.title!, link);
    postFromFrame(LEARNER.title!, { opendict: "size", height: 900 });
    postFromFrame(LEARNER.title!, { opendict: "escape" });
    expect([...others, made].map(({ onmessage }) => onmessage)).toEqual([null, null, null]);
    expect(shell.sent("look_up")).toEqual([]);
    expect(frameOf(LEARNER.title!).style.height).toBe("300px");
    expect(document.activeElement).toBe(frameOf(LEARNER.title!));
  });

  it("plays audio only from the Entry's own Dictionary, and Pronounce the first the Entries offer", async () => {
    const played: string[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(function (this: HTMLMediaElement) {
      played.push(this.src);
      return Promise.resolve();
    });
    const { user } = await open("serendipity");
    const own = "http://odentry.localhost/learner/uk/serendipity.mp3";
    sayFromFrame(LEARNER.title!, { opendict: "sound", href: "sound://uk/serendipity.mp3" });
    sayFromFrame(LEARNER.title!, { opendict: "sound", href: "sound://../kokugo/private.mp3" });
    expect(played[0]).toBe(own);
    expect(played.slice(1).every((url) => url.startsWith("http://odentry.localhost/learner/"))).toBe(true);
    played.length = 0;
    await user.click(screen.getByRole("button", { name: "Pronounce" }));
    await user.keyboard("{Alt>}p{/Alt}");
    expect(played).toEqual([own, own]);
    vi.restoreAllMocks();
  });

  it("says when a sound cannot be played, but not when another one takes its place", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const { user } = await open("serendipity");
    let interrupt = () => {};
    vi.spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementationOnce(() => new Promise((_, reject) => (interrupt = () => reject(new Error("aborted")))))
      .mockImplementationOnce(() => Promise.resolve());
    await user.keyboard("{Alt>}p{/Alt}");
    await user.keyboard("{Alt>}p{/Alt}");
    interrupt();
    await Promise.resolve();
    expect(said()).toBeNull();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("no decoder"));
    await user.keyboard("{Alt>}p{/Alt}");
    await waitFor(() => expect(said()).toBe("This sound could not be played."));
    vi.restoreAllMocks();
  });

  it("offers no Pronounce without audio", async () => {
    await open("serene");
    expect(screen.queryByRole("button", { name: "Pronounce" })).toBeNull();
  });
});

describe("keys pressed inside an Entry", () => {
  const keys = (key: string, code: string, held: object) => ({ opendict: "key", key, code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...held });

  it("reach the window's shortcuts, and Esc goes back to the search field", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    Element.prototype.scrollIntoView = vi.fn();
    sayFromFrame(LEARNER.title!, keys("2", "Digit2", { altKey: true }));
    expect(document.activeElement?.getAttribute("aria-label")).toBe(KOKUGO.title);
    sayFromFrame(LEARNER.title!, { opendict: "escape" });
    expect(document.activeElement).toBe(searchField());
    sayFromFrame(LEARNER.title!, keys("k", "KeyK", { ctrlKey: true }));
    await screen.findByRole("dialog", { name: "Command palette" });
  });

  it("take nothing back and end nothing, which a script could ask for as well", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await user.click(await screen.findByRole("button", { name: "Add to Word Book" }));
    await waitFor(() => expect(said()).toBe("Saved “serve” to Word Book."));
    sayFromFrame(LEARNER.title!, keys("z", "KeyZ", { ctrlKey: true }));
    sayFromFrame(LEARNER.title!, keys("q", "KeyQ", { ctrlKey: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(shell.kept.wordBooks.books).toHaveLength(1);
    expect(shell.changes("word_books")).toHaveLength(1);
    expect(shell.sent("quit")).toEqual([]);
  });

  it("save the word on the page, but never take it and its note out again", async () => {
    const { user, shell } = await openApp();
    const save = keys("d", "KeyD", { ctrlKey: true });
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    sayFromFrame(LEARNER.title!, save);
    await screen.findByRole("button", { name: "In Word Book" });
    sayFromFrame(LEARNER.title!, save);
    sayFromFrame(LEARNER.title!, save);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(shell.changes("word_books")).toHaveLength(1);
    searchField().focus();
    await user.keyboard("{Control>}d{/Control}"); // the reader's own press still does
    await screen.findByRole("button", { name: "Add to Word Book" });
  });

  it("are refused unless they press a shortcut", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    const palette = keys("k", "KeyK", { ctrlKey: true });
    sayFromFrame(LEARNER.title!, keys("a", "KeyA", {}));
    sayFromFrame(LEARNER.title!, { ...palette, ctrlKey: "yes" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
