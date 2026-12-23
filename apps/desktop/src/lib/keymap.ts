import { useEffect, useEffectEvent } from "react";
import { IS_MAC, MOD } from "./platform";
import { composing } from "./text";

/**
 * The keyboard map: every shortcut of the app's windows, in one place, with how the
 * interface shows it and how assistive technology names it.
 */
const SHORTCUTS = {
  palette: { hint: `${MOD} K` },
  focusSearch: { hint: "/" },
  back: { hint: "Alt ←" },
  forward: { hint: "Alt →" },
  save: { hint: `${MOD} D` },
  undo: { hint: `${MOD} Z` },
  settings: { hint: `${MOD} ,` },
  quit: { hint: `${MOD} Q` },
  pronounce: { hint: "Alt P" },
  previousDictionary: { hint: "Alt ↑" },
  nextDictionary: { hint: "Alt ↓" },
  /** Answered by the search field, over a list that can forget a headword. */
  forget: { hint: "Shift Del" },
  zoomIn: { hint: `${MOD} =` },
  zoomOut: { hint: `${MOD} −` },
  zoomReset: { hint: `${MOD} 0` },
} as const;

export type ShortcutName = keyof typeof SHORTCUTS;

/** `jump` goes to the nth Dictionary on the page, from 0. */
export type Shortcut = { kind: ShortcutName } | { kind: "jump"; index: number };

/** What a key press is made of: the fields of a keyboard event the map reads. */
export interface Keys {
  key: string;
  code: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** The shortcut modifier (⌘ on macOS, Ctrl elsewhere) and no other modifier. */
function modOnly(keys: Keys): boolean {
  return (IS_MAC ? keys.metaKey && !keys.ctrlKey : keys.ctrlKey && !keys.metaKey) && !keys.altKey;
}

/** Alt (Option on macOS) and no other modifier. */
function altOnly(keys: Keys): boolean {
  return keys.altKey && !keys.ctrlKey && !keys.metaKey && !keys.shiftKey;
}

const WITH_ALT: Record<string, ShortcutName> = {
  ArrowLeft: "back",
  ArrowRight: "forward",
  ArrowUp: "previousDictionary",
  ArrowDown: "nextDictionary",
};
const WITH_MOD: Record<string, ShortcutName> = { k: "palette", l: "focusSearch", d: "save", z: "undo", q: "quit", ",": "settings" };

/**
 * The shortcut `keys` press, if any. `inTextField`: the focus is where the reader types,
 * so a bare `/` is typed, not a shortcut.
 */
export function shortcutOf(keys: Keys, inTextField = false): Shortcut | null {
  const key = keys.key.length === 1 ? keys.key.toLowerCase() : keys.key;
  if (altOnly(keys)) {
    if (WITH_ALT[key]) return { kind: WITH_ALT[key] };
    if (keys.code === "KeyP" || key === "p") return { kind: "pronounce" };
    // By code first: Alt (Option) with a digit types another character on some layouts.
    const digit = /^(?:Digit|Numpad)([1-9])$/.exec(keys.code)?.[1] ?? /^[1-9]$/.exec(key)?.[0];
    return digit ? { kind: "jump", index: Number(digit) - 1 } : null;
  }
  // Zoom takes ⌘/Ctrl with or without Shift: "+" is Shift+= on many layouts.
  if ((keys.ctrlKey || keys.metaKey) && !keys.altKey) {
    if (key === "=" || key === "+" || keys.code === "NumpadAdd") return { kind: "zoomIn" };
    if (key === "-" || keys.code === "NumpadSubtract") return { kind: "zoomOut" };
    if (key === "0" || keys.code === "Numpad0") return { kind: "zoomReset" };
  }
  if (modOnly(keys) && !keys.shiftKey) return WITH_MOD[key] ? { kind: WITH_MOD[key] } : null;
  if (key === "/" && !keys.altKey && !keys.ctrlKey && !keys.metaKey && !inTextField) return { kind: "focusSearch" };
  return null;
}

/** Whether `target` takes typing: a text field, a list box or editable content. */
export function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !["button", "checkbox", "radio", "range", "reset", "submit", "color", "file", "image"].includes(target.type);
}

/** The shortcut a keyboard event presses, if any; none while an IME is composing. */
function shortcutOfEvent(event: KeyboardEvent): Shortcut | null {
  if (composing(event)) return null;
  return shortcutOf(event, isTextField(event.target));
}

/**
 * Answers the window's shortcuts, wherever the focus is in it (inside an Entry frame too:
 * the frame reports its keys and EntryFrame presses them again). `answer` hears whether the
 * press came `fromEntry`, where a script may have made it up. It returns false for a
 * shortcut it leaves alone; one it takes never reaches the webview, which would otherwise
 * navigate, bookmark or zoom.
 */
export function useShortcuts(answer: (shortcut: Shortcut, fromEntry: boolean) => boolean | void) {
  useKeys((event) => {
    const shortcut = shortcutOfEvent(event);
    // The keys pressed in a frame's own document never reach this one.
    if (shortcut && answer(shortcut, event.target instanceof HTMLIFrameElement) !== false) event.preventDefault();
  });
}

/** Answers Esc wherever nothing nearer to the focus has. */
export function useEscape(answer: () => void) {
  useKeys((event) => {
    if (event.key !== "Escape" || composing(event)) return;
    event.preventDefault();
    answer();
  });
}

/** Hears the keys pressed anywhere in the window that nothing nearer has answered. */
function useKeys(hear: (event: KeyboardEvent) => void) {
  const heard = useEffectEvent((event: KeyboardEvent) => {
    if (!event.defaultPrevented) hear(event);
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => heard(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
}

/** A shortcut's keys as the interface shows them ("Ctrl K", "Alt ←"). */
export function hintOf(shortcut: ShortcutName): string {
  return SHORTCUTS[shortcut].hint;
}

export function jumpHint(index: number): string | undefined {
  return index < 9 ? `Alt ${index + 1}` : undefined;
}

const ARIA_KEYS: Record<string, string> = { "←": "ArrowLeft", "→": "ArrowRight", "↑": "ArrowUp", "↓": "ArrowDown", "⌘": "Meta", Ctrl: "Control", "−": "-" };

/** A keyboard hint in the form `aria-keyshortcuts` takes ("Control+K"). */
export function ariaKeys(hint: string): string {
  return hint
    .split(" ")
    .map((key) => ARIA_KEYS[key] ?? key)
    .join("+");
}

/**
 * The shortcuts an Entry frame may press. A Dictionary's script can have a key the reader
 * presses in its Entry pass for any other, so none of these ends, undoes or removes
 * anything: `save` from there only ever saves. `FRAME_SCRIPT` (src-tauri/src/entry_protocol.rs) reports the same keys.
 */
const FROM_FRAMES: ReadonlySet<Shortcut["kind"]> = new Set<Shortcut["kind"]>([
  ...(["palette", "focusSearch", "settings", "save", "pronounce", "back", "forward"] as const),
  ...(["jump", "previousDictionary", "nextDictionary", "zoomIn", "zoomOut", "zoomReset"] as const),
]);

/** Presses keys pressed inside an Entry frame on the frame itself, for the app's own document to hear. */
export function press(keys: Keys, target: EventTarget): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { ...keys, bubbles: true, cancelable: true }));
}

/**
 * A key press an Entry frame reported, as the app accepts it: exactly the fields of
 * `Keys` with the right types and plausible values, pressing one of the shortcuts frames
 * may press. Anything else is null.
 */
export function keysFromFrame(message: Record<string, unknown>): Keys | null {
  const { key, code, altKey, ctrlKey, metaKey, shiftKey } = message;
  if (typeof key !== "string" || key.length === 0 || key.length > 16) return null;
  if (typeof code !== "string" || !/^[A-Za-z0-9]{0,24}$/.test(code)) return null;
  if (typeof altKey !== "boolean" || typeof ctrlKey !== "boolean" || typeof metaKey !== "boolean" || typeof shiftKey !== "boolean") return null;
  const keys = { key, code, altKey, ctrlKey, metaKey, shiftKey };
  // The frame reports `/` only where the reader was not typing.
  const shortcut = shortcutOf(keys, false);
  return shortcut && FROM_FRAMES.has(shortcut.kind) ? keys : null;
}
