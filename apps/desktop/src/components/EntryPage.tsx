import { useEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { useAppearance } from "../lib/appearance";
import type { Answers, Entry } from "../lib/ipc";
import type { FoundPage } from "../lib/lookup";
import { usePlaySound } from "../lib/sound";
import { EntryFrame, INITIAL_HEIGHT } from "./EntryFrame";
import { IconButton, Note, PageHead } from "./kit";
import { sectionId } from "./ThumbIndex";

/** How many Entries load as soon as the page shows. The rest wait until they are near, or the reader stays. */
const AT_ONCE = 3;
/** A reader who has not typed on for this long is reading: everything loads. */
const STAYS_AFTER = 250;

/** What the reader can do with one Dictionary's section. The Mini Window offers none of it. */
export interface SectionControls {
  /** The Dictionaries folded on the page. */
  folded: ReadonlySet<string>;
  onFold: (dictionaryId: string) => void;
  onAllowNetwork: (entry: Entry) => void;
  onAsAuthored: (entry: Entry) => void;
}

/**
 * The page head and one section per answering Dictionary, each Entry in its own sandboxed
 * frame. An `entry://` link in any Entry looks its headword up; a `sound://` link plays
 * from its own Dictionary.
 */
export function EntryPage({
  page,
  meta,
  actions,
  controls,
  onLookUp,
  onEscape,
}: {
  page: FoundPage;
  /** Beside the headword: how many Dictionaries answered, or how the word was found. */
  meta?: ReactNode;
  actions?: ReactNode;
  controls?: SectionControls;
  onLookUp: (headword: string) => void;
  /** Esc, with the focus in an Entry. */
  onEscape: () => void;
}) {
  const compact = !controls;
  const pronunciation = page.entries.find((entry) => entry.pronunciation)?.pronunciation;
  const [stays, setStays] = useState(page.entries.length <= AT_ONCE);
  useEffect(() => {
    if (stays) return;
    const timer = setTimeout(() => setStays(true), STAYS_AFTER);
    return () => clearTimeout(timer);
  }, [stays]);

  return (
    <article>
      <PageHead title={page.headword} compact={compact} actions={actions}>
        {pronunciation && pronunciation !== page.headword ? <span className="font-serif text-index text-text-secondary select-text">{pronunciation}</span> : null}
        {meta}
      </PageHead>
      {page.entries.map((entry, index) => (
        <EntrySection
          key={entry.dictionaryId}
          entry={entry}
          now={stays || index < AT_ONCE}
          controls={controls}
          onLookUp={onLookUp}
          onEscape={onEscape}
        />
      ))}
      <Unread failures={page.failures} />
    </article>
  );
}

/** Dictionaries that may have the word but could not be read. */
export function Unread({ failures }: { failures: Answers["failures"] }) {
  const { t } = useI18n();
  if (failures.length === 0) return null;
  return (
    <div className="border-t border-rule pt-sm">
      {failures.map((failure) => (
        <Note key={failure.dictionaryTitle}>{t.couldNotAnswer(failure.dictionaryTitle, failure.reason)}</Note>
      ))}
    </div>
  );
}

function EntrySection({
  entry,
  now,
  controls,
  onLookUp,
  onEscape,
}: {
  entry: Entry;
  /** Load it now rather than when it comes near. */
  now: boolean;
  controls: SectionControls | undefined;
  onLookUp: (headword: string) => void;
  onEscape: () => void;
}) {
  const { t } = useI18n();
  const playSound = usePlaySound();
  const { appearance, scheme } = useAppearance();
  const dark = scheme === "dark";
  const open = !controls?.folded.has(entry.dictionaryId);
  const id = sectionId(entry.dictionaryId);
  // In the dark theme an Entry is recoloured, or keeps its own white page as authored.
  const whitePage = dark && entry.asAuthored;
  return (
    <section id={id} tabIndex={-1} aria-label={entry.dictionaryTitle} className="scroll-mt-0 border-rule outline-offset-4 [&+&]:border-t">
      <div className={`flex items-center gap-xs bg-paper ${controls ? "sticky -top-4.5 z-1 h-9" : "h-7.5"}`}>
        <h2 className="-ml-1.75 min-w-0 flex-1 truncate text-title font-bold">【{entry.dictionaryTitle}】</h2>
        {controls ? (
          <>
            {dark ? (
              <IconButton
                icon="page"
                label={t.asAuthored}
                title={entry.asAuthored ? t.shownAsAuthored : t.shownRecoloured}
                pressed={entry.asAuthored}
                onClick={() => controls.onAsAuthored(entry)}
              />
            ) : null}
            <IconButton
              icon="network"
              label={t.allowNetwork}
              title={entry.allowNetwork ? t.networkAllowed : t.networkBlocked}
              pressed={entry.allowNetwork}
              onClick={() => controls.onAllowNetwork(entry)}
            />
            <span className={open ? "" : "-rotate-90"}>
              <IconButton icon="chevron" label={open ? t.collapse : t.expand} aria-expanded={open} aria-controls={`${id}-body`} onClick={() => controls.onFold(entry.dictionaryId)} />
            </span>
          </>
        ) : null}
      </div>
      {/* Folded, the Entry stays loaded out of sight, so unfolding shows it as it was. */}
      <div id={`${id}-body`} hidden={!open} className="pb-3.5">
        <div className={whitePage ? "max-w-measure rounded-sharp bg-india-paper px-3 pt-2.5 pb-3" : undefined}>
          <WhenNear now={now}>
            {/* One frame, one document: a frame listens only to the first it loads. The switch
                makes a new one too, so that the Entry loads again under its new policy. */}
            <EntryFrame
              key={`${entry.allowNetwork} ${entry.src}`}
              dictionaryTitle={entry.dictionaryTitle}
              src={entry.src}
              onLink={onLookUp}
              onSound={playSound}
              onEscape={onEscape}
              textSize={appearance.textSize}
              recolour={dark && !entry.asAuthored}
            />
          </WhenNear>
        </div>
      </div>
    </section>
  );
}

/** Holds its content back until `now`, or until its place comes near the window. */
function WhenNear({ now, children }: { now: boolean; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const show = now || near;
  useEffect(() => {
    if (show || !place.current) return;
    const observer = new IntersectionObserver((seen) => {
      if (seen.some((entry) => entry.isIntersecting)) setNear(true);
    });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [show]);
  return show ? children : <div ref={place} style={{ height: INITIAL_HEIGHT }} />;
}
