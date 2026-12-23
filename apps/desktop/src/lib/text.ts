import type { SyntheticEvent } from "react";

/** The language to mark dictionary words with: kana set a headword in the Japanese serif. */
export function languageOf(text: string): "ja" | undefined {
  return /[぀-ヿ]/.test(text) ? "ja" : undefined;
}

/**
 * An IME is composing: its keys and its text are not the reader's yet. WebKit reports the
 * key that ends a composition after it has ended, as key 229.
 */
export function composing(event: SyntheticEvent | Event): boolean {
  const { isComposing, keyCode } = ("nativeEvent" in event ? event.nativeEvent : event) as Partial<KeyboardEvent & InputEvent>;
  return Boolean(isComposing) || keyCode === 229;
}
