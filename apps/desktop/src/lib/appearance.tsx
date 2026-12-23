import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { catalogues, I18nContext, type Locale } from "../i18n";
import { appearanceStore, DATA_REPLACED, on, type Appearance, type AppearanceChange, type Stamped } from "./ipc";
import { useShortcuts } from "./keymap";
import { quietly } from "./quietly";

/** How the page reads if the shell cannot say. */
const DEFAULTS: Appearance = { theme: "system", allAsAuthored: false, textSize: 16, zoom: 100 };

export const TEXT_SIZES = { min: 10, max: 32 } as const;
/** The zoom steps, as browsers offer them. */
const ZOOMS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
export const ZOOM = { min: 50, max: 200 } as const;

/** The next zoom step up (+1) or down (-1) from `zoom`. */
export function zoomStep(zoom: number, by: 1 | -1): number {
  return by > 0 ? (ZOOMS.find((step) => step > zoom) ?? ZOOM.max) : (ZOOMS.findLast((step) => step < zoom) ?? ZOOM.min);
}

/** The scheme actually on screen: the reader's choice, or the operating system's. */
type Scheme = "light" | "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribeToSystem(changed: () => void) {
  const query = window.matchMedia(DARK_QUERY);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

export function systemScheme(): Scheme {
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

interface AppearanceControls {
  appearance: Appearance;
  scheme: Scheme;
  /**
   * Changes a part of it, on screen at once and then in the reader's preferences. If it
   * cannot be kept it goes back to what it was, and the promise rejects.
   */
  setAppearance: (change: AppearanceChange) => Promise<void>;
}

const AppearanceContext = createContext<AppearanceControls>({ appearance: DEFAULTS, scheme: "light", setAppearance: () => Promise.resolve() });

/**
 * How the page reads: interface language, theme, text size and zoom, the same in every
 * window. The document says so in `data-theme` (which the stylesheet follows) and `lang`
 * (which picks CJK fonts). Nothing shows until it is known, so the window never opens in
 * the wrong theme or language. `system` is the system's language.
 */
export function AppearanceProvider({ system, children }: { system: Locale; children: ReactNode }) {
  const [appearance, setShown] = useState<Appearance | null>(null);
  /** As the shell last had it, the changes it has yet to keep, and both together: what is shown. */
  const kept = useRef<Stamped<Appearance>>({ revision: 0, value: DEFAULTS });
  const unkept = useRef<AppearanceChange[]>([]);
  const shown = useRef(DEFAULTS);
  const saving = useRef<Promise<unknown>>(Promise.resolve());

  const show = useCallback(() => {
    shown.current = Object.assign({}, kept.current.value, ...unkept.current) as Appearance;
    setShown(shown.current);
  }, []);

  useEffect(() => {
    const hear = (news: Stamped<Appearance>) => {
      if (news.revision > kept.current.revision) kept.current = news;
      show();
    };
    // Without an answer the defaults do, and the first change says what is wrong.
    const load = () => void appearanceStore.load().then(hear, show);
    const stops = [on(appearanceStore.name, hear, load), on(DATA_REPLACED, load)];
    return () => stops.forEach((stop) => stop());
  }, [show]);

  const setAppearance = useCallback(
    (change: AppearanceChange) => {
      unkept.current = [...unkept.current, change];
      show();
      const saved = saving.current.then(async () => {
        try {
          const now = await appearanceStore.change(change);
          if (now.revision > kept.current.revision) kept.current = now;
        } finally {
          unkept.current = unkept.current.filter((other) => other !== change);
          show();
        }
      });
      saving.current = quietly(saved, "whoever asked for the change hears of it");
      return saved;
    },
    [show],
  );

  useShortcuts(({ kind }) => {
    if (kind !== "zoomIn" && kind !== "zoomOut" && kind !== "zoomReset") return false;
    if (!appearance) return; // it is not known yet what to zoom from
    const { zoom } = shown.current;
    const next = kind === "zoomReset" ? 100 : zoomStep(zoom, kind === "zoomIn" ? 1 : -1);
    if (next !== zoom) void quietly(setAppearance({ zoom: next }), "the page goes back to its size");
  });

  const systems = useSyncExternalStore(subscribeToSystem, systemScheme);
  const scheme = !appearance || appearance.theme === "system" ? systems : appearance.theme;
  const locale = appearance?.language ?? system;

  useEffect(() => {
    if (!appearance) return;
    const root = document.documentElement;
    root.dataset.theme = scheme;
    root.style.colorScheme = scheme;
    root.lang = locale;
  }, [appearance, scheme, locale]);

  const i18n = useMemo(() => ({ locale, t: catalogues[locale] }), [locale]);
  if (!appearance) return null;
  return (
    <I18nContext value={i18n}>
      <AppearanceContext value={{ appearance, scheme, setAppearance }}>{children}</AppearanceContext>
    </I18nContext>
  );
}

export function useAppearance() {
  return use(AppearanceContext);
}
