import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** Within this distance of the page's edge a drag scrolls it. */
const EDGE = 48;

/**
 * Reordering a list by its rows' grips: drag one with the pointer, or move it with ↑, ↓,
 * Home and End while it has the focus. Rows stay where they are during a drag; a rule
 * shows where the row would go, and it goes there on release. Esc lets it stay.
 *
 * `ids` are the rows in order; each row carries its id in `data-row`. `onPlace` moves a
 * row to just before another one, or (null) to the end.
 */
export function useReorder(ids: string[], onPlace: (id: string, before: string | null) => void) {
  const [drag, setDrag] = useState<{ id: string; before: string | null } | null>(null);
  /** Ends the drag under way without moving anything. */
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  function place(id: string, before: string | null) {
    const at = ids.indexOf(id);
    if (before !== id && before !== (ids[at + 1] ?? null)) onPlace(id, before);
  }

  function grab(id: string, event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || stop.current) return;
    event.preventDefault(); // no text selection, no focus moving off the grip
    const grip = event.currentTarget;
    grip.focus({ preventScroll: true });
    const list = grip.closest<HTMLElement>("[data-reorder]")!;
    const page = list.closest("main");
    const pointer = event.pointerId;
    let y = event.clientY;
    let before: string | null | undefined;
    let frame = 0;
    grip.setPointerCapture?.(pointer);

    /** The row the pointer is above the middle of: the dragged one would go before it. */
    const aim = () => {
      const rows = [...list.querySelectorAll<HTMLElement>("[data-row]")];
      const below = rows.find((row) => {
        const box = row.getBoundingClientRect();
        return y < box.top + box.height / 2;
      });
      before = below?.dataset.row ?? null;
      setDrag({ id, before });
    };
    const scroll = () => {
      if (page) {
        const box = page.getBoundingClientRect();
        const past = y < box.top + EDGE ? y - box.top - EDGE : y > box.bottom - EDGE ? y - box.bottom + EDGE : 0;
        if (past !== 0) {
          page.scrollTop += Math.max(-EDGE, Math.min(past, EDGE)) / 4;
          aim();
        }
      }
      frame = requestAnimationFrame(scroll);
    };
    const move = (moved: globalThis.PointerEvent) => {
      if (moved.pointerId !== pointer) return;
      y = moved.clientY;
      if (before === undefined) frame = requestAnimationFrame(scroll);
      aim();
    };
    const end = (ended: globalThis.PointerEvent) => {
      if (ended.pointerId !== pointer) return;
      stop.current?.();
      if (ended.type === "pointerup" && before !== undefined) place(id, before);
    };
    const escape = (pressed: globalThis.KeyboardEvent) => {
      if (pressed.key !== "Escape") return;
      pressed.preventDefault();
      pressed.stopPropagation();
      stop.current?.();
    };
    stop.current = () => {
      stop.current = null;
      cancelAnimationFrame(frame);
      grip.removeEventListener("pointermove", move);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) grip.removeEventListener(type, end);
      window.removeEventListener("keydown", escape, true);
      setDrag(null);
    };
    grip.addEventListener("pointermove", move);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) grip.addEventListener(type, end);
    window.addEventListener("keydown", escape, true);
  }

  function step(id: string, event: KeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = ids.indexOf(id);
    const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: ids.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (to < 0 || to >= ids.length || to === at) return;
    place(id, to < at ? ids[to]! : (ids[to + 1] ?? null));
  }

  return {
    /** The props of a row's grip. */
    grip: (id: string) => ({
      onPointerDown: (event: PointerEvent<HTMLElement>) => grab(id, event),
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => step(id, event),
    }),
    /** The props of a row: which it is, whether it is being dragged and whether the dragged one would go before (or, for the last, after) it. */
    row: (id: string) => ({
      "data-row": id,
      "data-dragged": drag?.id === id ? "" : undefined,
      "data-drop": drag === null ? undefined : drag.before === id ? "before" : drag.before === null && ids.at(-1) === id ? "after" : undefined,
    }),
  };
}
