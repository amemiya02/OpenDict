import { Fragment, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { ariaKeys, hintOf } from "../lib/keymap";
import { useExpiry, useMessages } from "../lib/messages";
import { Hint, IconButton } from "./kit";

/** A click here leaves the focus, and what is being typed, where it is. */
const keepFocus = (event: MouseEvent) => event.preventDefault();

/**
 * The line under the page. It turns to the cover's colours while it has something to say
 * about what the reader did, with a way to take it back; otherwise it shows `children`, or
 * takes no room without any.
 */
export function StatusLine({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const { message, undo, dismiss } = useMessages();
  /** The message the reader is at, with the pointer or the focus. */
  const [held, setHeld] = useState<number | null>(null);
  useExpiry(message, held === message?.id);
  const line = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<EventTarget | null>(null);
  const hold = () => setHeld(message?.id ?? null);
  /** The pointer or the focus left it, but the other may still be there. */
  const release = () => {
    if (!line.current?.matches(":hover, :focus-within")) setHeld(null);
  };

  /** Answers the message; the focus, if it was on it, goes back to where it came from. */
  function answer(action: () => void) {
    const focused = line.current!.contains(document.activeElement);
    action();
    if (!focused) return;
    const from = cameFrom.current;
    const back = from instanceof HTMLElement && from.isConnected ? from : document.querySelector<HTMLElement>("main h1");
    (back ?? document.querySelector("input"))?.focus({ preventScroll: true });
  }

  return (
    <footer
      data-speaking={message ? "" : undefined}
      className={`flex items-center gap-lg overflow-hidden border-rule bg-paper px-xl text-label text-text-secondary tabular-nums select-none data-speaking:bg-cover data-speaking:text-on-cover max-narrow:px-lg ${message || children ? "min-h-row border-t" : ""}`}
    >
      {/* Always there, so that assistive technology notices when it speaks. */}
      <div
        ref={line}
        role={message?.problem ? "alert" : "status"}
        onPointerEnter={hold}
        // Another message may have come up under the pointer.
        onPointerMove={hold}
        onPointerLeave={release}
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) cameFrom.current = event.relatedTarget;
          hold();
        }}
        onBlur={release}
        className={message ? "flex min-w-0 flex-1 items-center gap-md" : "contents"}
      >
        {message ? (
          // New buttons for a new message: a press meant for the old one never answers it.
          <Fragment key={message.id}>
            <span className="min-w-0 py-1 [overflow-wrap:anywhere]">{message.text}</span>
            {message.undo ? (
              <button
                type="button"
                aria-keyshortcuts={ariaKeys(hintOf("undo"))}
                onMouseDown={keepFocus}
                onClick={() => answer(undo)}
                className="flex h-5 flex-none items-center gap-1.5 rounded-sharp border border-on-cover-muted px-1.5 text-on-cover hover:bg-cover-edge"
              >
                {t.undo} <Hint keys={hintOf("undo")} />
              </button>
            ) : null}
            <span className="ml-auto">
              <IconButton onCover icon="close" label={t.dismiss} onMouseDown={keepFocus} onClick={() => answer(dismiss)} />
            </span>
          </Fragment>
        ) : null}
      </div>
      {/* Only out of sight: an update being fetched goes on behind what is said meanwhile. */}
      <div hidden={message !== null} className="contents">
        {children}
      </div>
    </footer>
  );
}
