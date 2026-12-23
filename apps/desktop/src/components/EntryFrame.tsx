import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { linkedHeadword, soundUrl } from "../lib/entryLinks";
import { keysFromFrame, press } from "../lib/keymap";

/** Height before the Entry document has reported its own. */
export const INITIAL_HEIGHT = 120;
/**
 * The height each Entry was last seen at, so that one shown again (Back, a toggled switch)
 * takes its room at once and the page does not jump. Forgotten when there are many.
 */
const lastHeights = new Map<string, number>();
const HEIGHTS_KEPT = 500;
/** A frame never grows past this, whatever its document claims. */
const MAX_HEIGHT = 200_000;
/**
 * The dark theme's recolouring: the frame is inverted as a picture, so dark type on the
 * Entry's (transparent) page turns paper-coloured on the navy page, and hues stay roughly
 * where they were. 0.92 rather than 1 lands black type on Night Paper Ink, not pure white.
 */
const RECOLOUR = "invert(0.92) hue-rotate(180deg)";

/**
 * Whether the reader has just clicked or pressed a key (transient user activation). A click
 * inside a frame counts for the window around it too. Where the webview cannot tell, yes.
 */
function readerJustActed(): boolean {
  return (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? true;
}

/**
 * The only element that ever shows Entry content. The document comes from the Entry
 * scheme, which sends it with a content security policy that sandboxes it again and keeps
 * it off the network unless the reader allowed it. The frame may run the Dictionary's
 * scripts but has an opaque origin: no access to the app, Tauri IPC, storage or other
 * Dictionaries. The document supplies typography defaults that its Dictionary can override.
 *
 * The app's own script in the document (FRAME_SCRIPT, src-tauri/src/entry_protocol.rs) can
 * say five things and nothing else: its height, an `entry://` link the reader clicked
 * (`onLink` gets the headword), a `sound://` link the reader clicked (`onSound` gets a URL
 * beneath this frame's own Dictionary), Esc pressed while the focus is in it (`onEscape`)
 * and a key the reader pressed in it that is one of the window's shortcuts (lib/keymap.ts),
 * which the frame presses again on itself, so the window answers it as if pressed there.
 * It says them through a port that the Dictionary's scripts cannot reach. What those say to
 * this window is never heard, and what the script says the reader did counts only if the
 * webview, too, says that the reader is here.
 *
 * It also tells the document the reader's base text size when it changes, and in the
 * dark theme recolours the frame from outside with a filter, never touching the document.
 */
export function EntryFrame({
  dictionaryTitle,
  src,
  onLink,
  onSound,
  textSize,
  recolour = false,
  onEscape,
}: {
  dictionaryTitle: string;
  src: string;
  onLink: (headword: string) => void;
  onSound: (url: string) => void;
  /** The reader's base text size; the Entry scheme serves documents with it already. */
  textSize: number;
  recolour?: boolean;
  onEscape: () => void;
}) {
  const { t } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(() => lastHeights.get(src) ?? INITIAL_HEIGHT);

  /** The focus is in this frame, as it is after any click or key in it. */
  const focused = () => frame.current !== null && document.activeElement === frame.current;
  /** And the reader has just clicked or pressed a key: a script's own clicks change neither. */
  const readerActedHere = () => focused() && readerJustActed();

  const hear = useEffectEvent((data: unknown) => {
    if (typeof data !== "object" || data === null) return;
    const message = data as { opendict?: unknown; height?: unknown; href?: unknown };
    switch (message.opendict) {
      case "size": {
        if (typeof message.height !== "number" || !Number.isFinite(message.height)) return;
        const said = Math.min(Math.max(Math.ceil(message.height), 0), MAX_HEIGHT);
        if (lastHeights.size >= HEIGHTS_KEPT) lastHeights.clear();
        lastHeights.set(src, said);
        setHeight(said);
        return;
      }
      case "link": {
        if (typeof message.href !== "string" || !readerActedHere()) return;
        const headword = linkedHeadword(message.href);
        if (headword !== null) onLink(headword);
        return;
      }
      case "key": {
        const keys = keysFromFrame(message as Record<string, unknown>);
        if (keys && readerActedHere()) press(keys, frame.current!);
        return;
      }
      case "escape":
        // Esc is the one key that does not count as the reader's doing for the webview.
        if (focused()) onEscape();
        return;
      case "sound": {
        if (typeof message.href !== "string" || !/^sound:\/\//i.test(message.href) || !readerActedHere()) return;
        const url = soundUrl(src, message.href);
        if (url !== null) onSound(url);
        return;
      }
    }
  });

  // The first thing the frame says is its port: the app's script runs before any other in
  // the document. A later one is a Dictionary's own, so a frame must not load twice: none is
  // moved in the document (FoundPage.id, lib/lookup.ts). Listening before it can load.
  useLayoutEffect(() => {
    let port: MessagePort | undefined;
    const listener = (event: MessageEvent) => {
      if (port || event.source !== frame.current?.contentWindow) return;
      port = event.ports[0];
      if (port) port.onmessage = ({ data }) => hear(data);
    };
    window.addEventListener("message", listener);
    return () => {
      window.removeEventListener("message", listener);
      port?.close();
    };
  }, []);

  // The document was served with the size of the moment; later changes reach it as a
  // message, so the Entry keeps its place and state. The origin is opaque, hence "*":
  // the message holds nothing but the number.
  const postTextSize = useCallback(() => {
    frame.current?.contentWindow?.postMessage({ opendict: "textSize", size: textSize }, "*");
  }, [textSize]);
  const served = useRef(textSize);
  useEffect(() => {
    if (served.current === textSize) return;
    served.current = textSize;
    postTextSize();
  }, [textSize, postTextSize]);

  return (
    <iframe
      ref={frame}
      sandbox="allow-scripts"
      title={t.entryFrameTitle(dictionaryTitle)}
      src={src}
      onLoad={postTextSize}
      style={{ height: `${height}px`, filter: recolour ? RECOLOUR : undefined }}
      // Light, like the document inside: with matching schemes the frame stays transparent.
      className="block w-full max-w-measure border-0 bg-transparent scheme-light"
    />
  );
}
