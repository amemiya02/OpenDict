import { useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type CSSProperties, type Ref, type RefObject } from "react";
import { useI18n } from "../i18n";
import { markOf } from "../lib/format";
import type { Entry } from "../lib/ipc";
import { jumpHint } from "../lib/keymap";

/** The element id of a Dictionary's section on the page, which its notch links to. */
export function sectionId(dictionaryId: string): string {
  return `dictionary-${dictionaryId}`;
}

export interface ThumbIndexHandle {
  /** Goes to the nth Dictionary on the page, from 0. */
  jump: (index: number) => void;
  /** Goes to the next (1) or the previous (-1) one. */
  step: (by: 1 | -1) => void;
}

/** How far below the top of the page a section's head must rise to become the current one. */
const READING_LINE = 64;

const BY_HAND = ["wheel", "pointerdown", "keydown", "touchstart"] as const;

/**
 * The thumb index cut into the fore-edge: one notch per answering Dictionary, in page
 * order. The current notch follows the page's scroll position; a click jumps to that
 * Dictionary. With many Dictionaries the notches stand closer together, as in a thick
 * book, and past that the rail scrolls with the reader. A notch seats in from the edge
 * when its Dictionary starts to answer, unless the reader asked for reduced motion.
 */
export function ThumbIndex({
  notches,
  unanswered = 0,
  page,
  pageId,
  compact = false,
  ref,
}: {
  notches: Pick<Entry, "dictionaryId" | "dictionaryTitle">[];
  /** How many of the Dictionaries asked had no Entry. */
  unanswered?: number;
  /** The scrolling page the sections are on. */
  page: RefObject<HTMLElement | null>;
  /** Changes when the page is another one. */
  pageId: number;
  /** The Mini Window's narrow rail: smaller notches, no captions. */
  compact?: boolean;
  ref?: Ref<ThumbIndexHandle>;
}) {
  const { t } = useI18n();
  const [current, setCurrent] = useState(0);
  const rail = useRef<HTMLElement>(null);
  // The notch last jumped to. A short last section can never rise to the reading line, so at
  // the foot of the page the jump decides which notch is current.
  const jumped = useRef<number | null>(null);

  /** Makes current the last section whose head has risen to the reading line. */
  const follow = useEffectEvent(() => {
    const scroller = page.current;
    if (!scroller) return;
    const line = scroller.getBoundingClientRect().top + READING_LINE;
    let reached = 0;
    notches.forEach((notch, index) => {
      const section = document.getElementById(sectionId(notch.dictionaryId));
      if (section && section.getBoundingClientRect().top <= line) reached = index;
    });
    const atFoot = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    if (atFoot) reached = jumped.current !== null && jumped.current >= reached ? jumped.current : notches.length - 1;
    setCurrent(reached);
  });

  function jump(index: number) {
    const notch = notches[index];
    const section = notch && document.getElementById(sectionId(notch.dictionaryId));
    if (!section) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    jumped.current = index;
    setCurrent(index);
    section.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
    section.focus({ preventScroll: true });
  }

  useImperativeHandle(ref, () => ({
    jump,
    // From where the last jump goes, not from where the smooth scrolling has got to.
    step: (by) => jump(Math.max(0, Math.min((jumped.current ?? current) + by, notches.length - 1))),
  }));

  // Follow the reader's scrolling. Scrolling by hand (wheel, scroll bar, keys) ends a jump.
  useEffect(() => {
    const scroller = page.current;
    if (!scroller) return;
    jumped.current = null;
    follow();
    const onScroll = () => follow();
    const byHand = (event: Event) => {
      // Alt with a key is a jump, not scrolling.
      if (!(event instanceof KeyboardEvent && event.altKey)) jumped.current = null;
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    for (const type of BY_HAND) scroller.addEventListener(type, byHand, { passive: true });
    // Entry frames grow as their content loads, which moves the sections without any
    // scrolling: follow those moves too, so the current notch never goes stale.
    const resized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onScroll);
    for (const child of scroller.children) resized?.observe(child);
    return () => {
      resized?.disconnect();
      scroller.removeEventListener("scroll", onScroll);
      for (const type of BY_HAND) scroller.removeEventListener(type, byHand);
    };
  }, [page, pageId]);

  // A rail longer than the window keeps the current notch in sight.
  useEffect(() => {
    const element = rail.current;
    const notch = element?.querySelector<HTMLElement>("[aria-current=true]");
    if (!element || !notch) return;
    const top = notch.offsetTop - element.offsetTop;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + notch.offsetHeight > element.scrollTop + element.clientHeight) element.scrollTop = top + notch.offsetHeight - element.clientHeight;
  }, [current, notches]);

  return (
    <nav
      ref={rail}
      aria-label={t.jumpToDictionary}
      className={`flex h-full flex-col overflow-x-hidden overflow-y-auto pb-lg [scrollbar-width:none] ${compact ? "pt-md" : "pt-6.5"}`}
    >
      {notches.map((notch, index) => {
        const keys = jumpHint(index);
        return (
          <a
            key={notch.dictionaryId}
            href={`#${sectionId(notch.dictionaryId)}`}
            // The caption may be hidden, or cut short: the name and the tooltip still say which.
            title={keys ? `${notch.dictionaryTitle} (${keys})` : notch.dictionaryTitle}
            aria-label={notch.dictionaryTitle}
            aria-current={index === current}
            onClick={(event) => {
              event.preventDefault();
              jump(index);
            }}
            style={{ "--i": Math.min(index, 12) } as CSSProperties}
            className={`group [container-type:size] flex min-h-5.5 items-center justify-end gap-2.5 text-right text-label text-text-secondary no-underline outline-offset-[-2px] hover:text-text aria-[current=true]:font-bold aria-[current=true]:text-text ${
              compact ? "basis-9.25" : "basis-13.25 pl-2.5 max-wide:pl-1"
            }`}
          >
            {compact ? null : <span className="line-clamp-2 leading-tight max-wide:hidden [@container_(max-height:30px)]:line-clamp-1">{notch.dictionaryTitle}</span>}
            <b
              className={`grid h-[calc(100%-min(7px,12%))] flex-none place-items-center rounded-l-full bg-notch font-serif font-bold text-notch-text group-hover:-translate-x-0.75 group-aria-[current=true]:bg-here group-aria-[current=true]:text-here-text motion-safe:animate-seat motion-safe:transition-[translate,background-color] motion-safe:duration-180 motion-safe:ease-out-expo motion-safe:[animation-delay:calc(var(--i)*28ms)] ${
                compact ? "w-7 text-body" : "w-10.5 text-search"
              }`}
            >
              {markOf(notch.dictionaryTitle)}
            </b>
          </a>
        );
      })}
      {unanswered > 0 ? (
        <p className="flex-none pt-1.5 pr-3 pl-2.5 text-right text-label text-text-secondary max-wide:hidden">{t.withoutEntry(unanswered)}</p>
      ) : null}
    </nav>
  );
}
