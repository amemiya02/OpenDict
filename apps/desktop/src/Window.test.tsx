import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { headwords, openApp, pageOf, said, searchField } from "./test/interface";
import type { FakeShellOptions } from "./test/shell";
import type { Stamped, WordBooks } from "./lib/ipc";

describe("native chrome", () => {
  const { dataset } = document.documentElement;

  it("marks the window with its platform and the material behind it, for the styles", async () => {
    await openApp({ chrome: { platform: "windows", material: "mica" } });
    await waitFor(() => expect([dataset.platform, dataset.material]).toEqual(["windows", "mica"]));
    expect(document.querySelector("[data-cover]")!.hasAttribute("data-tauri-drag-region")).toBe(false);
  });

  it("makes the cover band the title bar on macOS; the search field in it does not drag the window", async () => {
    await openApp({ chrome: { platform: "macos", material: null } });
    await waitFor(() => expect(document.querySelector("[data-cover]")!.getAttribute("data-tauri-drag-region")).toBe("deep"));
    expect(screen.getByRole("search").getAttribute("data-tauri-drag-region")).toBe("false");
    expect(dataset.material).toBeUndefined();
  });
});

describe("what the other window changes", () => {
  it("is never missed, not even while this one is still loading", async () => {
    let listen = () => {};
    const { shell, user } = await openApp({ history: ["serve"], deafUntil: { history: new Promise((resolve) => (listen = resolve)) } });
    shell.kept.history = ["serene", "serve"];
    await shell.emit("history", shell.kept.history); // nobody hears it
    listen();
    await user.click(screen.getByRole("button", { name: "History" }));
    await waitFor(() => expect(headwords()).toEqual(["serene", "serve"]));
  });
});

describe("the keyboard map", () => {
  it("/ and Ctrl+L go to the search field from anywhere, but / is typed in a text field", async () => {
    const { user } = await openApp();
    const field = searchField();
    act(() => field.blur());
    await user.keyboard("/");
    expect(document.activeElement).toBe(field);
    await user.keyboard("a/b");
    expect(field.value).toBe("a/b");
    act(() => field.blur());
    await user.keyboard("{Control>}l{/Control}");
    expect(document.activeElement).toBe(field);
  });

  it("Page Down and Page Up in the search field turn the page beneath it", async () => {
    const { user } = await openApp();
    const page = screen.getByRole("main");
    page.scrollBy = vi.fn();
    Object.defineProperty(page, "clientHeight", { value: 600 });
    await user.type(searchField(), "{PageDown}{PageUp}");
    expect(vi.mocked(page.scrollBy).mock.calls).toEqual([[{ top: 540 }], [{ top: -540 }]]);
  });

  it("Ctrl+, opens the settings and goes back from them", async () => {
    const { user } = await openApp();
    await user.keyboard("{Control>},{/Control}");
    await pageOf("Settings");
    await user.keyboard("{Control>},{/Control}");
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });

  it("Ctrl+Z in a text field the reader has typed in is the field's own", async () => {
    const { user, shell } = await openApp({ history: ["serve"] });
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(said()).toBe("History cleared."));
    await user.type(searchField(), "s");
    expect(fireEvent.keyDown(searchField(), { key: "z", ctrlKey: true })).toBe(true); // left to the field
    expect(shell.changes("history")).toHaveLength(1);
  });

  it("looks up a word handed over from the Mini Window, wherever the reader was", async () => {
    const { user, shell } = await openApp();
    await user.click(screen.getByRole("button", { name: "Library" }));
    await shell.emit("open-in-main", "serene");
    await pageOf("serene");
    await waitFor(() => expect(shell.kept.history).toEqual(["serene"]));
  });
});

describe("quitting", () => {
  it("is Ctrl+Q's, and only that ends OpenDict: closing the window may keep it running", async () => {
    const { user, shell } = await openApp();
    await user.keyboard("{Control>}q{/Control}");
    expect(shell.sent("quit")).toHaveLength(1);
    await user.keyboard("{Control>},{/Control}");
    screen.getByText(/OpenDict keeps running after its main window is closed\. Ctrl Q in the main window quits it\./);
  });
});

describe("changes to what is kept", () => {
  it("are shown as last made, whatever order the shell's answers arrive in", async () => {
    const { shell } = await openApp({ history: ["serve"] });
    const earlier = shell.stamped(["serve", "serene"]);
    await shell.emit("history", ["server"]);
    await shell.emit("history", earlier);
    screen.getByRole("button", { name: "server" });
    expect(screen.queryByRole("button", { name: "serene" })).toBeNull();
  });

  it("lose their offer to be taken back as soon as the next is asked for", async () => {
    const { user, shell } = await openApp({ history: ["serve", "serene"] });
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("option", { name: "serve" }));
    await user.click(searchField());
    await user.keyboard("{Shift>}{Delete}{/Shift}");
    await waitFor(() => expect(said()).toBe("Removed “serve” from History."));
    const release = shell.hold("change_history");
    await user.keyboard("{Control>}k{/Control}clear history{Enter}");
    expect(said()).toBeNull(); // Undo now would take back the change under way
    await release();
    await waitFor(() => expect(said()).toBe("History cleared."));
  });

  it("are told without that offer when another change has been asked for since", async () => {
    const { user, shell } = await openApp({ history: ["serve", "serene", "server"] });
    await user.click(screen.getByRole("button", { name: "History" }));
    const first = shell.hold("change_history", ({ change }) => (change as { headword: string }).headword === "serve");
    const second = shell.hold("change_history", ({ change }) => (change as { headword: string }).headword === "serene");
    await user.click(screen.getByTitle("Remove serve from History"));
    await user.click(screen.getByTitle("Remove serene from History"));
    expect(shell.changes("history")).toHaveLength(1); // one after the other
    await first();
    await waitFor(() => expect(said()).toBe("Removed “serve” from History."));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull(); // it would take the other one back
    await second();
    await waitFor(() => expect(said()).toBe("Removed “serene” from History."));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(headwords()).toEqual(["serene", "server"]));
  });

  it("are told without that offer when the other window has made a later one", async () => {
    const made: ((kept: WordBooks) => void)[] = [];
    const { user, shell } = await openApp({ commands: { change_word_books: () => new Promise((resolve) => made.push(resolve)) } });
    const books = (name: string): WordBooks => ({ books: [{ id: 1, name, words: [] }], current: 1 });
    await user.type(searchField(), "serve{Enter}");
    await user.click(await screen.findByRole("button", { name: "Add to Word Book" }));
    const later: Stamped<WordBooks> = shell.stamped(books("Renamed there"));
    await shell.emit("word-books", later); // heard of before the answer to the change made here
    act(() => made[0]!(books("Reading")));
    await waitFor(() => expect(said()).toBe("Saved “serve” to Reading."));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("cannot be taken back once the data is read from another place", async () => {
    const { user, shell } = await openApp({ history: ["serve"] });
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(said()).toBe("History cleared."));
    await shell.emit("data-replaced");
    expect(said()).toBeNull();
  });
});

describe("the status line", () => {
  it("answers a click without taking the caret from the search field", async () => {
    const { user } = await openApp({ history: ["serve"] });
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(searchField());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(document.activeElement).toBe(searchField());
    await screen.findByRole("option", { name: "serve" });
  });

  it("answered from the keyboard, gives the focus back to where it came from", async () => {
    const { user } = await openApp({ history: ["serve"] });
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    const from = screen.getByRole("button", { name: "Settings" });
    act(() => from.focus());
    act(() => undo.focus());
    await user.keyboard("{Enter}");
    expect(said()).toBeNull();
    expect(document.activeElement).toBe(from);
  });

  it("says how many Dictionaries answer, which leads to the Library", async () => {
    const { user } = await openApp();
    await user.click(screen.getByRole("button", { name: "3 dictionaries" }));
    await pageOf("Library");
  });

  it("drops good news after a while, but not while the pointer is on it; a problem stays", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { user, shell } = await openApp({ history: ["serve"] });
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await user.click(screen.getByRole("button", { name: "History" }));
      await user.click(screen.getByRole("button", { name: "Clear" }));
      await waitFor(() => expect(said()).toBe("History cleared."));
      fireEvent.pointerEnter(screen.getByRole("status"));
      await pass(20_000);
      expect(said()).toBe("History cleared.");
      fireEvent.pointerLeave(screen.getByRole("status"));
      await pass(9_000);
      expect(said()).toBeNull();

      // Nor while the focus is on it. A message the reader was at holds no later one.
      await user.click(screen.getByRole("button", { name: "Suggestions" }));
      await user.type(searchField(), "serve{Enter}");
      await user.keyboard("{Control>}d{/Control}");
      await waitFor(() => expect(said()).toBe("Saved “serve” to Word Book."));
      act(() => screen.getByRole("button", { name: "Undo" }).focus());
      await pass(20_000);
      expect(said()).toBe("Saved “serve” to Word Book.");
      fireEvent.pointerEnter(screen.getByRole("status"));
      fireEvent.pointerLeave(screen.getByRole("status")); // the pointer only crossed it
      await pass(20_000);
      expect(said()).toBe("Saved “serve” to Word Book.");
      act(() => searchField().focus());
      fireEvent.pointerEnter(screen.getByRole("status"));
      await user.keyboard("{Control>}d{/Control}");
      await waitFor(() => expect(said()).toBe("Removed “serve” from Word Book."));
      await pass(9_000);
      expect(said()).toBeNull();

      shell.refuse("change_history", "the disk is full");
      await user.clear(searchField());
      await user.type(searchField(), "serene{Enter}");
      await waitFor(() => expect(said()).toBe("That did not work: the disk is full"));
      await pass(60_000);
      expect(said()).toBe("That did not work: the disk is full");
      await user.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(said()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("updates", () => {
  const release = { rid: 7, currentVersion: "0.1.0", version: "0.2.0", date: "2026-12-01T00:00:00Z", body: "Release notes", rawJson: {} };
  const announcing = (install: (args: Record<string, unknown>) => unknown): FakeShellOptions => ({
    commands: { "plugin:updater|check": () => release, "plugin:updater|download_and_install": install },
  });

  it("are offered when there is a new release, downloaded with their progress, and restarted into", async () => {
    let finish = () => {};
    const { user, shell } = await openApp(
      announcing(({ onEvent }) => {
        const { onmessage } = onEvent as { onmessage: (event: unknown) => void };
        onmessage({ event: "Started", data: { contentLength: 200 } });
        onmessage({ event: "Progress", data: { chunkLength: 50 } });
        return new Promise<void>((resolve) => {
          finish = () => {
            onmessage({ event: "Finished" });
            resolve();
          };
        });
      }),
    );
    await screen.findByText("OpenDict 0.2.0 is available.");
    await user.click(screen.getByRole("button", { name: "Install and restart" }));
    await screen.findByText("Downloading OpenDict 0.2.0… 25%");
    act(() => finish());
    await screen.findByText("Installing OpenDict 0.2.0…");
    await waitFor(() => expect(shell.sent("plugin:process|restart")).toHaveLength(1));
  });

  it("go on being fetched, once, while the line says something else", async () => {
    const { user, shell } = await openApp({ history: ["serve"], ...announcing(() => new Promise(() => {})) });
    await user.click(await screen.findByRole("button", { name: "Install and restart" }));
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(said()).toBe("History cleared."));
    expect(screen.queryByRole("status", { name: /Downloading/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    screen.getByText("Downloading OpenDict 0.2.0…");
    expect(screen.queryByRole("button", { name: "Install and restart" })).toBeNull();
    expect(shell.sent("plugin:updater|check")).toHaveLength(1);
  });

  it("say why they failed and are offered again", async () => {
    const { user } = await openApp(announcing(() => Promise.reject("the signature does not match")));
    await user.click(await screen.findByRole("button", { name: "Install and restart" }));
    await screen.findByText("OpenDict 0.2.0 could not be installed: the signature does not match");
    screen.getByRole("button", { name: "Install and restart" });
  });

  it("are never mentioned when the check fails", async () => {
    await openApp({ commands: { "plugin:updater|check": () => Promise.reject("offline") } });
    expect(said()).toBeNull();
    expect(screen.queryByText(/OpenDict 0/)).toBeNull();
  });
});
