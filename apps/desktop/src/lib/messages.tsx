import { createContext, use, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { isTextField } from "./keymap";

/** How long good news stays on the status line. */
const NEWS_FOR = 8_000;

/** What the status line says: news of something the reader did, or a problem. */
export interface Message {
  text: string;
  /** Something did not work. It stays until it is dismissed or the reader asks for something else. */
  problem?: boolean;
  /** A problem the reader has to have seen: it stays until dismissed, behind whatever else is said meanwhile. */
  lasting?: boolean;
  /** Takes back what it is news of. */
  undo?: () => void;
  /** What it is about: it goes when that changes again. */
  about?: string;
}

/** A message once said; the id tells it from any other, whatever they say. */
type Said = Message & { id: number };

interface Messages {
  message: Said | null;
  say: (message: Message) => void;
  /** Says that something the reader asked for did not work. */
  sayProblem: (problem: unknown) => void;
  /** Waits for what the reader `asked` for; if it fails, says so and resolves to null. */
  attempt: <Answer>(asked: Promise<Answer>) => Promise<Answer | null>;
  /** The reader asks for something else: an earlier failure is no longer news, nor is what was said `about` it. */
  supersede: (about?: string) => void;
  /** Takes the message off the status line. */
  dismiss: () => void;
  /** Takes back what the message is news of; false when nothing can be. */
  undo: () => boolean;
  /** The undo shortcut, which is a text field's own once the reader has typed in it. */
  undoByKey: () => boolean;
}

const MessagesContext = createContext<Messages | null>(null);

interface Line {
  passing: Said | null;
  lasting: Said | null;
}

const shown = ({ passing, lasting }: Line) => passing ?? lasting;

/**
 * The one place where the app speaks to the reader about what they did: every change that
 * can be taken back offers that here, and every failure is said here. StatusLine shows it.
 */
export function MessagesProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [line, setLine] = useState<Line>({ passing: null, lasting: null });
  const latest = useRef(line);
  const count = useRef(0);
  /** The reader has typed since the message: the undo shortcut is their text's again. */
  const typed = useRef(false);

  useEffect(() => {
    const onInput = () => {
      typed.current = true;
    };
    document.addEventListener("input", onInput);
    return () => document.removeEventListener("input", onInput);
  }, []);

  const messages = useMemo(() => {
    const put = (change: Partial<Line>) => {
      latest.current = { ...latest.current, ...change };
      setLine(latest.current);
    };
    const say = (message: Message) => {
      typed.current = false;
      const said = { ...message, id: ++count.current };
      put(message.lasting ? { lasting: said } : { passing: said });
    };
    const sayProblem = (problem: unknown) => say({ text: t.didNotWork(problem instanceof Error ? problem.message : String(problem)), problem: true });
    const supersede = (about?: string) => {
      const { passing } = latest.current;
      if (passing && (passing.problem || (about !== undefined && passing.about === about))) put({ passing: null });
    };
    const undo = () => {
      const takeBack = shown(latest.current)?.undo;
      if (!takeBack) return false;
      put({ passing: null });
      takeBack();
      return true;
    };
    return {
      say,
      sayProblem,
      supersede,
      dismiss: () => put(latest.current.passing ? { passing: null } : { lasting: null }),
      attempt: async <Answer,>(asked: Promise<Answer>) => {
        supersede();
        try {
          return await asked;
        } catch (problem) {
          sayProblem(problem);
          return null;
        }
      },
      undo,
      undoByKey: () => !(typed.current && isTextField(document.activeElement)) && undo(),
    };
  }, [t]);

  return <MessagesContext value={useMemo(() => ({ message: shown(line), ...messages }), [line, messages])}>{children}</MessagesContext>;
}

export function useMessages(): Messages {
  const messages = use(MessagesContext);
  if (!messages) throw new Error("no MessagesProvider");
  return messages;
}

/** Drops good news after a while, but never while the reader is at it (`held`). */
export function useExpiry(message: Message | null, held: boolean) {
  const { dismiss } = useMessages();
  useEffect(() => {
    if (!message || message.problem || held) return;
    const timer = setTimeout(dismiss, NEWS_FOR);
    return () => clearTimeout(timer);
  }, [message, held, dismiss]);
}
