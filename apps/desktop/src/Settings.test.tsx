import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { App } from "./App";
import { Foundation } from "./mount";
import { frameOf, openApp, pageOf, said, searchField } from "./test/interface";
import { fakeShell, KOKUGO, LEARNER, type FakeShellOptions } from "./test/shell";

vi.mock("./lib/reload", () => ({ reloadInterface: vi.fn() }));

const root = document.documentElement;

/** Lets the operating system's theme be set, and changed while the app runs. */
function systemTheme(dark: boolean) {
  const listeners = new Set<() => void>();
  let matches = dark;
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return matches && media.includes("dark");
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) =>
    act(() => {
      matches = next;
      for (const listener of listeners) listener();
    });
}

afterEach(() => void vi.unstubAllGlobals());

async function openSettings(options: FakeShellOptions = {}) {
  const opened = await openApp(options);
  await opened.user.click(screen.getByRole("button", { name: /^(Settings|设置|設定)$/ }));
  return opened;
}

describe("the theme", () => {
  it("keeps every preference when the zoom is changed before they are known", async () => {
    let answer = () => {};
    const asked = new Promise<void>((resolve) => (answer = resolve));
    const shell = fakeShell({ appearance: { theme: "dark", textSize: 20 }, deafUntil: { appearance: asked } });
    render(<App />, { wrapper: Foundation });
    fireEvent.keyDown(document.body, { key: "+", code: "Equal", ctrlKey: true });
    answer();
    await screen.findByRole("combobox");
    expect(shell.sent("change_appearance")).toEqual([]);
    fireEvent.keyDown(document.body, { key: "+", code: "Equal", ctrlKey: true });
    await waitFor(() => expect(shell.appearance).toMatchObject({ theme: "dark", textSize: 20, zoom: 110 }));
  });

  it("follows the operating system, also when it changes, until the reader picks one", async () => {
    const change = systemTheme(false);
    const { user, shell } = await openSettings({ appearance: { theme: "system" } });
    expect(root.dataset.theme).toBe("light");
    change(true);
    expect(root.dataset.theme).toBe("dark");
    await user.click(within(screen.getByRole("group", { name: "Theme" })).getByRole("radio", { name: "Light" }));
    expect(root.dataset.theme).toBe("light");
    await waitFor(() => expect(shell.appearance.theme).toBe("light"));
  });

  it("goes back to what it was when it could not be kept, and says so", async () => {
    const { user, shell } = await openSettings();
    shell.refuse("change_appearance", "the disk is full");
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(said()).toBe("That did not work: the disk is full"));
    expect(root.dataset.theme).toBe("light");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Light" }).checked).toBe(true);
  });

  it("follows a change made in another window, and a late answer does not take it back", async () => {
    const { shell } = await openApp();
    const earlier = shell.stamped({ ...shell.appearance, theme: "light" });
    await shell.emit("appearance", { ...shell.appearance, theme: "dark" });
    expect(root.dataset.theme).toBe("dark");
    await shell.emit("appearance", earlier);
    expect(root.dataset.theme).toBe("dark");
  });

  it("changes one thing at a time, leaving what the other window changed meanwhile", async () => {
    const { user, shell } = await openSettings({ appearance: { zoom: 100 } });
    const release = shell.hold("change_appearance");
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await shell.emit("appearance", { ...shell.appearance, zoom: 150 });
    expect(root.dataset.theme).toBe("dark"); // still on screen, though the shell has yet to keep it
    screen.getByText("150%");
    await release();
    expect(shell.sent("change_appearance")).toEqual([{ change: { theme: "dark" } }]);
  });
});

describe("Entries in the dark theme", () => {
  const authored = (title: string) => within(screen.getByRole("region", { name: title })).queryByRole("button", { name: "Show as authored" });

  it("are recoloured, unless the reader has their Dictionary shown as authored", async () => {
    const { user, shell } = await openApp({ appearance: { theme: "dark" } });
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    expect(frameOf(LEARNER.title!).style.filter).not.toBe("");
    const frame = frameOf(LEARNER.title!);
    await user.click(authored(LEARNER.title!)!);
    await waitFor(() => expect(frameOf(LEARNER.title!).style.filter).toBe(""));
    expect(frameOf(LEARNER.title!)).toBe(frame); // recoloured in place
    expect(frameOf(KOKUGO.title!).style.filter).not.toBe("");
    expect(shell.sent("set_as_authored")).toEqual([{ dictionaryId: "learner", asAuthored: true }]);
  });

  it("are all shown as authored at once from the settings", async () => {
    const { user } = await openApp({ appearance: { theme: "dark" } });
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    await user.keyboard("{Control>},{/Control}");
    await user.click(screen.getByRole("checkbox", { name: "Show every dictionary as authored in the dark theme" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(frameOf(LEARNER.title!).style.filter).toBe(""));
    expect(authored(LEARNER.title!)!.getAttribute("aria-pressed")).toBe("true");
  });

  it("have no such switch in the light theme", async () => {
    const { user } = await openApp();
    await user.type(searchField(), "serve{Enter}");
    await pageOf("serve");
    expect(authored(LEARNER.title!)).toBeNull();
    expect(frameOf(LEARNER.title!).style.filter).toBe("");
  });
});

describe("text size and zoom", () => {
  it("change by steps within their limits", async () => {
    const { user, shell } = await openSettings({ appearance: { textSize: 31, zoom: 175 } });
    const press = (name: string) => user.click(screen.getByRole("button", { name }));
    await press("Larger text");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Larger text" }).disabled).toBe(true);
    await press("Zoom in");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Zoom in" }).disabled).toBe(true);
    await waitFor(() => expect(shell.appearance).toMatchObject({ textSize: 32, zoom: 200 }));
  });

  it("zoom with the keyboard from anywhere, the last of quick presses winning", async () => {
    const { user, shell } = await openApp();
    await user.click(searchField());
    await user.keyboard("{Control>}==={/Control}");
    await waitFor(() => expect(shell.appearance.zoom).toBe(150));
    await user.keyboard("{Control>}-{/Control}");
    await waitFor(() => expect(shell.appearance.zoom).toBe(125));
    await user.keyboard("{Control>}0{/Control}");
    await waitFor(() => expect(shell.appearance.zoom).toBe(100));
  });

  it("give an open Entry a new text size without reloading it", async () => {
    const { user, shell } = await openApp();
    await user.type(searchField(), "serene{Enter}");
    await pageOf("serene");
    const frame = frameOf(LEARNER.title!);
    const post = vi.spyOn(frame.contentWindow!, "postMessage");
    await shell.emit("appearance", { ...shell.appearance, textSize: 20 });
    expect(post).toHaveBeenCalledWith({ opendict: "textSize", size: 20 }, "*");
    expect(frameOf(LEARNER.title!)).toBe(frame);
  });
});

describe("the interface language", () => {
  it("is the system's until the reader picks one, switches at once, and goes back", async () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ja-JP"]);
    const { user, shell } = await openSettings();
    await pageOf("設定");
    expect(root.lang).toBe("ja");
    await user.click(screen.getByRole("radio", { name: "简体中文" }));
    await pageOf("设置");
    expect(root.lang).toBe("zh-CN");
    await waitFor(() => expect(shell.appearance.language).toBe("zh-CN"));
    await user.click(within(screen.getByRole("group", { name: "界面语言" })).getByRole("radio", { name: "跟随系统" }));
    await pageOf("設定");
    await waitFor(() => expect(shell.appearance.language).toBeNull());
    vi.restoreAllMocks();
  });

  it("opens in the one the reader chose", async () => {
    await openSettings({ appearance: { language: "zh-CN" } });
    await pageOf("设置");
  });
});

describe("the Mini Window's settings", () => {
  const change = () => screen.findByRole("button", { name: "Change the shortcut: Look up the selection" });

  it("record a new shortcut from the keys pressed, by their place on the keyboard", async () => {
    const { user, shell } = await openSettings();
    expect((await change()).textContent).toBe("Ctrl Alt D");
    await user.click(await change());
    expect((await change()).textContent).toBe("Press the new shortcut…");
    await user.keyboard("{Control>}{Shift>}l{/Shift}{/Control}");
    await waitFor(async () => expect((await change()).textContent).toBe("Ctrl Shift L"));
    expect(shell.sent("set_shortcut")).toEqual([{ role: "lookUpSelection", accelerator: "Control+Shift+KeyL" }]);
  });

  it("refuse a key without a modifier, and Esc leaves the shortcut and the page as they were", async () => {
    const { user, shell } = await openSettings();
    await user.click(await change());
    await user.keyboard("l");
    screen.getByText("A shortcut needs Ctrl, Alt, Shift or ⌘ and one other key.");
    await user.keyboard("{Escape}");
    expect((await change()).textContent).toBe("Ctrl Alt D");
    await pageOf("Settings");
    expect(shell.sent("set_shortcut")).toEqual([]);
  });

  it("say why the shell refused a shortcut, and which one another application has", async () => {
    const { user, shell } = await openSettings({ mini: { unavailable: ["lookUpSelection"] } });
    await screen.findByText("Another application already uses this shortcut.");
    shell.refuse("set_shortcut", "that shortcut is taken");
    await user.click(await change());
    await user.keyboard("{Control>}l{/Control}");
    await waitFor(() => expect(said()).toBe("That did not work: that shortcut is taken"));
  });

  it("turn a shortcut off and clipboard watching on", async () => {
    const { user } = await openSettings();
    await user.click(await screen.findByRole("button", { name: "Turn off the shortcut: Look up the selection" }));
    await waitFor(async () => expect((await change()).textContent).toBe("Off"));
    const watch = screen.getByRole<HTMLInputElement>("checkbox", { name: "Also look up whatever I copy" });
    expect(watch.checked).toBe(false);
    await user.click(watch);
    await waitFor(() => expect(watch.checked).toBe(true));
  });
});

describe("the data directory", () => {
  const holds = (path: string) => Promise.reject({ kind: "holdsData", detail: path });

  it("moves into the folder the reader chooses, and nowhere when they choose none", async () => {
    let chosen: string | null = null;
    const { user, shell } = await openSettings({ commands: { choose_folder: () => chosen } });
    await screen.findByText("/data");
    await user.click(screen.getByRole("button", { name: "Move…" }));
    expect(shell.sent("move_data_directory")).toEqual([]);
    chosen = "/synced";
    await user.click(screen.getByRole("button", { name: "Move…" }));
    await screen.findByText("/synced");
    expect(said()).toBe("Your data is now in /synced.");
  });

  it("stays where it was when a move fails", async () => {
    const { user, shell } = await openSettings({ commands: { choose_folder: () => "/full" } });
    shell.refuse("move_data_directory", { kind: "failed", detail: "the disk is full" });
    await user.click(await screen.findByRole("button", { name: "Move…" }));
    await waitFor(() => expect(said()).toBe("Your data could not be moved and is still in /data: the disk is full"));
  });

  it("uses the data already in a folder only when the reader says so", async () => {
    const { reloadInterface } = await import("./lib/reload");
    const { user, shell } = await openSettings({ commands: { choose_folder: () => "/synced", move_data_directory: () => holds("/synced") } });
    await user.click(await screen.findByRole("button", { name: "Move…" }));
    await screen.findByText(/^\/synced already holds OpenDict data/);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(shell.sent("use_data_directory")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Move…" }));
    await user.click(await screen.findByRole("button", { name: "Use that data" }));
    await waitFor(() => expect(reloadInterface).toHaveBeenCalled());
    expect(shell.sent("use_data_directory")).toEqual([{ path: "/synced" }]);
  });

  it("says when it cannot be found, and lets the reader choose another", async () => {
    const { user, shell } = await openSettings({
      dataDirectory: { path: "/gone", isDefault: false, problem: "not found" },
      commands: { choose_folder: () => "/found" },
    });
    await screen.findByText(/^Your data directory cannot be found/);
    await user.click(screen.getByRole("button", { name: "Choose a folder…" }));
    await waitFor(() => expect(shell.sent("use_data_directory")).toEqual([{ path: "/found" }]));
  });

  it("says at the start which damaged files were set aside, until the reader has seen it", async () => {
    const { user } = await openApp({ setAside: ["/data/history.json.damaged"], history: ["serve"] });
    await waitFor(() => expect(said()).toContain("/data/history.json.damaged"));
    await user.click(screen.getByRole("button", { name: "History" }));
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(said()).toBe("History cleared."));
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(said()).toContain("/data/history.json.damaged"); // it had only stepped back
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(said()).toBeNull();
  });

  it("read from another place, shows in every window what is kept there", async () => {
    const { shell } = await openApp({ history: ["serve"] });
    screen.getByRole("button", { name: "serve" });
    Object.assign(shell.kept, { history: ["serene"] });
    await shell.emit("data-replaced");
    await screen.findByRole("button", { name: "serene" });
    expect(screen.queryByRole("button", { name: "serve" })).toBeNull();
  });
});
