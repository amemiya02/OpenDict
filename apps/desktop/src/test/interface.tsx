import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../App";
import { MiniApp } from "../MiniApp";
import { Foundation } from "../mount";
import { fakeShell, type FakeShellOptions } from "./shell";

/** Opens the main window on a fake shell and waits until it can be used. */
export async function openApp(options: FakeShellOptions = {}) {
  const shell = fakeShell(options);
  const user = userEvent.setup();
  const { container, unmount } = render(<App />, { wrapper: Foundation });
  await screen.findByRole("combobox", { name: field });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return { shell, user, container, unmount };
}

/** Opens the Mini Window on a fake shell. */
export async function openMini(options: FakeShellOptions = {}) {
  const shell = fakeShell({ ...options, window: "mini" });
  const user = userEvent.setup();
  render(<MiniApp />, { wrapper: Foundation });
  await screen.findByRole("searchbox");
  return { shell, user };
}

/** The search field's name in any interface language. */
const field = /Type a word|输入要查的词|調べたい語を入力/;

export function searchField() {
  return screen.getByRole<HTMLInputElement>("combobox", { name: field });
}

/** The page's head once `headword` is on it. */
export function pageOf(headword: string) {
  return screen.findByRole("heading", { level: 1, name: `【${headword}】` });
}

/** The headwords in the column, as drawn. */
export function headwords() {
  return screen.queryAllByRole("option").map((row) => row.dataset.headword);
}

export function currentHeadword() {
  return screen.queryAllByRole("option").find((row) => row.getAttribute("aria-selected") === "true")?.dataset.headword;
}

/** What the status line says, if it is saying something. */
export function said() {
  return document.querySelector("footer[data-speaking], footer footer[data-speaking]")?.querySelector("[role=status], [role=alert]")?.querySelector("span")?.textContent ?? null;
}

export function frameOf(dictionary: string) {
  return screen.getByTitle<HTMLIFrameElement>(`Entry from ${dictionary}`);
}

/** As much of a message port as the app uses. */
type Port = Pick<MessagePort, "onmessage" | "close">;
/** By document, not by frame: one that is moved or reloaded has another. */
const ports = new WeakMap<Window, Port>();

/** A message to the app's window, as any script in a frame can send one. */
export function postFromFrame(dictionary: string, message: Record<string, unknown>, { port, source }: { port?: Port; source?: Window | null } = {}) {
  const event = new MessageEvent("message", { data: message, source: source === undefined ? frameOf(dictionary).contentWindow : source });
  Object.defineProperty(event, "ports", { value: port ? [port] : [] });
  act(() => void window.dispatchEvent(event));
}

/**
 * The app's own script in `dictionary`'s frame says something, through the port it hands
 * over first of all; with the reader's focus in the frame unless `focused` says no.
 */
export function sayFromFrame(dictionary: string, message: Record<string, unknown>, focused = true) {
  const frame = frameOf(dictionary);
  const document = frame.contentWindow!;
  let port = ports.get(document);
  if (!port) {
    port = { onmessage: null, close: () => {} };
    ports.set(document, port);
    postFromFrame(dictionary, { opendict: "port" }, { port });
  }
  act(() => {
    if (focused) frame.focus();
    port.onmessage!.call(port as MessagePort, new MessageEvent("message", { data: message }));
  });
}
