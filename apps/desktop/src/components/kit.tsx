/**
 * The pieces every part of the interface is set with (DESIGN.md, Components). Sizes,
 * colours and type come from the tokens in styles.css; nothing here or above it uses
 * others.
 */

import { useState, type ButtonHTMLAttributes, type FormEvent, type InputHTMLAttributes, type ReactNode, type Ref } from "react";
import { useI18n } from "../i18n";
import { markOf } from "../lib/format";
import { ariaKeys } from "../lib/keymap";
import { composing, languageOf } from "../lib/text";

const ICONS = {
  back: "M10 3 5 8l5 5",
  forward: "M6 3l5 5-5 5",
  close: "M4 4l8 8M12 4l-8 8",
  check: "M3.5 8.5l3 3 6-7",
  chevron: "M4 6l4 4 4-4",
  column: "M2.5 3h11v10h-11zM6.5 3v10",
  search: "M11.5 7a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0ZM10.5 10.5 14 14",
  sound: "M2.5 6v4H5l3.5 3V3L5 6zM11 5.5a3.5 3.5 0 0 1 0 5",
  bookmark: "M4.5 2.5h7v11L8 10.8l-3.5 2.7z",
  page: "M4 2.5h5.5L12 5v8.5H4zM9.5 2.5V5H12",
  network: "M13.5 8a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM2.5 8h11M8 2.5c-1.8 1.6-2.6 3.4-2.6 5.5s.8 3.9 2.6 5.5c1.8-1.6 2.6-3.4 2.6-5.5S9.8 4.1 8 2.5Z",
  commands: "M3 4.5 6.5 8 3 11.5M8.5 11.5H13",
  library: "M3 3h2.5v10H3zM5.5 3H8v10H5.5zM9.4 3.6l2.3-.6 2 9.4-2.3.6z",
  settings: "M2.5 5h5M11 5h2.5M11 5a1.75 1.75 0 1 1-3.5 0A1.75 1.75 0 0 1 11 5ZM2.5 11H5M8.5 11h5M8.5 11A1.75 1.75 0 1 1 5 11a1.75 1.75 0 0 1 3.5 0Z",
  minus: "M4 8h8",
  plus: "M4 8h8M8 4v8",
  grip: "M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01",
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  return (
    <svg
      className={`size-4 flex-none stroke-current ${name === "grip" ? "stroke-2" : "stroke-[1.3]"}`}
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill={filled ? "currentColor" : "none"}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/** A keyboard hint beside a control's label. */
export function Hint({ keys, boxed = false }: { keys: string; boxed?: boolean }) {
  return (
    <kbd aria-hidden="true" className={`font-sans text-hint font-normal whitespace-nowrap ${boxed ? "rounded-sharp border border-hair px-1 leading-4" : "opacity-90"}`}>
      {keys}
    </kbd>
  );
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className"> & {
  /** Its shortcut, as the interface shows it. */
  keys?: string;
  icon?: IconName;
  /** Toggled on or off; on is solid ink. */
  pressed?: boolean;
  /** No outline, for the lesser action in a row. */
  quiet?: boolean;
};

export function Button({ keys, icon, pressed, quiet = false, children, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-keyshortcuts={keys && ariaKeys(keys)}
      {...rest}
      className={`inline-flex flex-none items-center justify-center gap-1.5 rounded-sharp whitespace-nowrap enabled:active:translate-y-px disabled:opacity-45 aria-pressed:bg-text aria-pressed:text-paper ${
        quiet ? "h-row px-sm text-note text-text-secondary enabled:hover:bg-shade enabled:hover:text-text" : "h-control border border-rule px-2.5 text-body text-text enabled:hover:bg-shade aria-pressed:enabled:hover:bg-text"
      }`}
    >
      {icon ? <Icon name={icon} filled={icon === "bookmark" && pressed === true} /> : null}
      <span>{children}</span>
      {keys ? <Hint keys={keys} /> : null}
    </button>
  );
}

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "aria-label"> & {
  label: string;
  icon: IconName;
  keys?: string;
  pressed?: boolean;
  /** On the cover band rather than the page. */
  onCover?: boolean;
};

/** A row-high square with an icon; its label is its name and its tooltip. */
export function IconButton({ label, icon, keys, pressed, onCover = false, title, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-keyshortcuts={keys && ariaKeys(keys)}
      title={(title ?? label) + (keys ? ` (${keys})` : "")}
      {...rest}
      className={`grid size-row flex-none place-items-center rounded-sharp disabled:opacity-35 ${
        onCover
          ? "text-on-cover-muted enabled:hover:bg-cover-edge enabled:hover:text-on-cover"
          : "text-text-secondary enabled:hover:bg-shade enabled:hover:text-text aria-pressed:bg-text aria-pressed:text-paper aria-pressed:enabled:hover:bg-text aria-pressed:enabled:hover:text-paper"
      }`}
    >
      <Icon name={icon} />
    </button>
  );
}

/** The head of every page: its title in the serif between 【 】, over a double rule. */
export function PageHead({
  title,
  compact = false,
  children,
  actions,
}: {
  title: string;
  /** The Mini Window's smaller head. */
  compact?: boolean;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-baseline gap-x-md gap-y-xs border-b-3 border-double border-rule pb-2.5">
      <h1
        tabIndex={-1}
        lang={languageOf(title)}
        className={`font-serif font-bold outline-0 select-text [overflow-wrap:anywhere] ${compact ? "-ml-2.25 text-headline" : "-ml-3.5 text-display"}`}
      >
        【{title}】
      </h1>
      {children}
      {actions ? <div className="ml-auto flex flex-wrap gap-1.5 self-center">{actions}</div> : null}
    </header>
  );
}

/** What stands beside a page's title: counts and the like. */
export function Meta({ children }: { children: ReactNode }) {
  return <span className="text-note text-text-secondary tabular-nums">{children}</span>;
}

/** A section of a page under its own heading. */
export function Section({ title, id, children }: { title: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-label={title} className="scroll-mt-md pt-xl outline-0">
      <h2 className="border-b border-rule pb-1.5 text-body font-bold">{title}</h2>
      {children}
    </section>
  );
}

/** A line of plain words from the app, in place of content or before it. */
export function Lead({ children, quiet = false }: { children: ReactNode; quiet?: boolean }) {
  return <p className={`max-w-measure py-lg text-lead ${quiet ? "text-text-secondary" : ""}`}>{children}</p>;
}

/** Small print under a control or a list. */
export function Note({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return (
    <p role={alert ? "alert" : undefined} className={`max-w-measure text-note ${alert ? "font-bold" : "text-text-secondary"}`}>
      {children}
    </p>
  );
}

/** A Dictionary's one-character mark, cut like a thumb notch. */
export function Mark({ title }: { title: string }) {
  return (
    <b aria-hidden="true" className="grid size-5.5 flex-none place-items-center rounded-l-full bg-notch font-serif text-note font-bold text-notch-text">
      {markOf(title)}
    </b>
  );
}

/** Words to go on to, set in columns like an index; picking one looks it up. */
export function WordList({ heading, words, onPick }: { heading: string; words: string[]; onPick: (word: string) => void }) {
  if (words.length === 0) return null;
  return (
    <section aria-label={heading} className="pt-lg">
      <h2 className="pb-1.5 text-body font-bold">{heading}</h2>
      <ul className="columns-[150px] gap-x-7 [column-rule:1px_solid_var(--hairline)]">
        {words.map((word) => (
          <li key={word}>
            <button
              type="button"
              lang={languageOf(word)}
              onClick={() => onPick(word)}
              className="-ml-1.5 block h-row w-full truncate rounded-sharp px-1.5 text-left font-serif text-index hover:bg-shade"
            >
              {word}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A row of lists to choose from (Groups, Word Books); the chosen one carries a rule. */
export function Tabs<Key>({
  label,
  tabs,
  current,
  onChoose,
  children,
}: {
  label: string;
  tabs: { key: Key; name: string; count: number }[];
  current: Key;
  onChoose: (key: Key) => void;
  /** Controls after the tabs. */
  children?: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-x-1 border-b border-rule">
      {tabs.map((tab) => (
        <button
          key={String(tab.key)}
          type="button"
          aria-pressed={tab.key === current}
          onClick={() => onChoose(tab.key)}
          className="flex h-line max-w-60 items-center gap-1.5 px-2.5 text-body text-text-secondary hover:bg-shade hover:text-text aria-pressed:text-text aria-pressed:shadow-[inset_0_2px_0_var(--rule)]"
        >
          <span className="truncate">{tab.name}</span>
          <small className="text-label text-text-secondary tabular-nums">{tab.count}</small>
        </button>
      ))}
      {children}
    </div>
  );
}

export function TextField({
  label,
  className = "",
  ref,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: string; ref?: Ref<HTMLInputElement> }) {
  return (
    <label className="flex min-w-0 flex-col gap-0.5 text-label text-text-secondary">
      {label}
      <input
        ref={ref}
        type="text"
        autoComplete="off"
        spellCheck={false}
        {...rest}
        className={`h-control min-w-0 rounded-sharp border border-field-rule bg-transparent px-sm text-body text-text focus-visible:border-rule focus-visible:outline-1 ${className}`}
      />
    </label>
  );
}

/**
 * A name typed in place, for something new or something renamed. Enter keeps it, Esc
 * leaves it; a name in `taken` is refused as it is typed.
 */
export function NameForm({
  label,
  initial = "",
  taken = [],
  takenNote,
  submit,
  onSubmit,
  onCancel,
}: {
  label: string;
  initial?: string;
  taken?: string[];
  takenNote?: string;
  submit: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState(initial);
  const name = text.trim();
  const refused = name !== initial && taken.includes(name);

  function keep(event: FormEvent) {
    event.preventDefault();
    if (name === "" || refused) return;
    if (name === initial) onCancel();
    else onSubmit(name);
  }

  return (
    <form onSubmit={keep} className="flex flex-wrap items-end gap-1.5 border-b border-hair py-sm">
      <TextField
        label={label}
        // The form opens because the reader asked to type a name.
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || composing(event)) return;
          event.preventDefault();
          onCancel();
        }}
        className="w-60"
      />
      <Button type="submit" disabled={name === "" || refused}>
        {submit}
      </Button>
      <Button quiet onClick={onCancel}>
        {t.cancel}
      </Button>
      {refused ? <Note alert>{takenNote}</Note> : null}
    </form>
  );
}
