import { IS_MAC } from "./platform";

/**
 * Global shortcuts as the shell keeps them ("Control+Alt+KeyD"): modifiers first, then the
 * key by its position, so that they do not depend on the keyboard layout.
 */

export function isModifier(key: string): boolean {
  return ["Control", "Alt", "Shift", "Meta", "OS", "AltGraph"].includes(key);
}

/** The accelerator a key press makes; null for a lone modifier, or a key without one. */
export function acceleratorOf(event: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "key" | "code">): string | null {
  if (isModifier(event.key) || !event.code) return null;
  const modifiers = [event.ctrlKey && "Control", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Super"].filter((part) => part !== false);
  return modifiers.length > 0 ? [...modifiers, event.code].join("+") : null;
}

const MODIFIER_NAMES: Record<string, string> = IS_MAC
  ? { Control: "⌃", Alt: "⌥", Shift: "⇧", Super: "⌘" }
  : { Control: "Ctrl", Alt: "Alt", Shift: "Shift", Super: "Win" };

const KEY_NAMES: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

/** An accelerator as keyboard hints show it: `Ctrl Alt D` (`⌃ ⌥ D` on macOS). */
export function shortcutLabel(accelerator: string): string {
  return accelerator
    .split("+")
    .map((part) => MODIFIER_NAMES[part] ?? KEY_NAMES[part] ?? part.replace(/^Key|^Digit/, "").replace(/^Numpad/, "Num "))
    .join(" ");
}
