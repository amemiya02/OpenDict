import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DATA_REPLACED, on, type Stamped, type Store, type Undo } from "./ipc";
import { useMessages } from "./messages";

/** What to tell the reader about a change, once it is made. */
type News<Kept> = string | ((kept: Kept) => string);

/**
 * Something the shell keeps for the reader (the Library, the Word Books, History), as this
 * window knows it: null until it has loaded.
 *
 * Changes are made one after another. One made with `news` says it on the status line and
 * can be taken back from there; the offer goes as soon as the next change is asked for,
 * since the shell takes back the latest one only.
 */
export function useStore<Kept, Change>(store: Store<Kept, Change | Undo>) {
  const { say, sayProblem, supersede } = useMessages();
  const [kept, setKept] = useState<Kept | null>(null);
  const revision = useRef(0);
  /** The change asked for last. */
  const latest = useRef<Promise<unknown>>(Promise.resolve());

  /** Takes note of the store as the shell says it is, unless something newer is known. */
  const hear = useCallback((news: Stamped<Kept>) => {
    if (news.revision <= revision.current) return;
    revision.current = news.revision;
    setKept(news.value);
  }, []);

  useEffect(() => {
    const load = () => void store.load().then(hear, sayProblem);
    const changed = (news: Stamped<Kept>) => {
      hear(news);
      if (store.shared) supersede(store.name);
    };
    const replaced = () => {
      supersede(store.name); // what it could take back went with the old data
      load();
    };
    const stops = [on(store.name, changed, load), on(DATA_REPLACED, replaced)];
    return () => stops.forEach((stop) => stop());
  }, [store, hear, supersede, sayProblem]);

  /** Makes a change after those before it; null when it did not work, which is said. */
  const send = useCallback(
    (change: Change | Undo): Promise<Stamped<Kept> | null> => {
      supersede(store.name);
      const done = latest.current
        .then(() => store.change(change))
        .then(
          (next) => {
            hear(next);
            return next;
          },
          (problem: unknown) => {
            sayProblem(problem);
            return null;
          },
        );
      latest.current = done;
      return done;
    },
    [store, hear, sayProblem, supersede],
  );

  const change = useCallback(
    async (change: Change, news?: News<Kept>): Promise<Kept | null> => {
      const sent = send(change);
      const next = await sent;
      if (next !== null && news !== undefined) {
        // With another change made meanwhile, undoing would take that one back: one asked
        // for here, or one the other window made, which this one has heard of already.
        const overtaken = latest.current !== sent || (store.shared && revision.current > next.revision);
        const undo = overtaken ? undefined : () => void send({ kind: "undo" });
        say({ text: typeof news === "function" ? news(next.value) : news, about: store.name, undo });
      }
      return next && next.value;
    },
    [store, send, say],
  );

  return useMemo(() => ({ kept, hear, change }), [kept, hear, change]);
}
