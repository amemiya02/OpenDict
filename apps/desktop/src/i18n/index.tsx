import { createContext, use } from "react";
import type { Language } from "../lib/ipc";
import { en, type Catalogue } from "./en";
import { ja } from "./ja";
import { zhCN } from "./zh-CN";

export type Locale = Language;

export const catalogues: Record<Locale, Catalogue> = { "zh-CN": zhCN, en, ja };

/** Each interface language by its own name, in the order the app offers them. */
export const LANGUAGES = [
  ["zh-CN", "简体中文"],
  ["en", "English"],
  ["ja", "日本語"],
] as const satisfies readonly (readonly [Locale, string])[];

/** Picks the interface language from the system's preferred languages; English if none match. */
export function pickLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const lower = tag.toLowerCase();
    if (lower === "zh" || lower.startsWith("zh-cn") || lower.startsWith("zh-hans") || lower.startsWith("zh-sg")) return "zh-CN";
    if (lower === "ja" || lower.startsWith("ja-")) return "ja";
    if (lower === "en" || lower.startsWith("en-")) return "en";
  }
  return "en";
}

/** The interface language on screen and its strings; AppearanceProvider provides it. */
export const I18nContext = createContext<{ locale: Locale; t: Catalogue }>({ locale: "en", t: en });

export function useI18n() {
  return use(I18nContext);
}
