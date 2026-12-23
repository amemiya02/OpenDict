import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import type { Group } from "../lib/ipc";
import { ariaKeys, hintOf } from "../lib/keymap";
import { COLUMN_ID } from "./HeadwordColumn";
import { Hint, Icon, IconButton, type IconName } from "./kit";

/**
 * The cover band over the main window: the app's name and the Current Group above the
 * headword column, then Back and Forward, the search field and the ways to the commands,
 * the Library and the settings.
 */
export function CoverBand({
  titleBar,
  groups,
  currentGroup,
  onGroup,
  columnOpen,
  onToggleColumn,
  canGoBack,
  canGoForward,
  onGo,
  view,
  onCommands,
  onToggleView,
  children,
}: {
  /** The band is also the window's title bar (macOS), with the system's controls at its left. */
  titleBar: boolean;
  groups: Group[];
  currentGroup: string | null;
  onGroup: (group: string | null) => void;
  /** Whether the column overlay of a narrow window shows. */
  columnOpen: boolean;
  onToggleColumn: () => void;
  canGoBack: boolean;
  canGoForward: boolean;
  onGo: (by: -1 | 1) => void;
  view: string;
  onCommands: () => void;
  /** Opens the Library or the settings, or goes back to the page from there. */
  onToggleView: (view: "library" | "settings") => void;
  /** The search field. */
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <header
      data-cover=""
      data-tauri-drag-region={titleBar ? "deep" : undefined}
      className="col-span-full flex items-center bg-cover text-on-cover select-none"
    >
      <div className="flex w-column flex-none items-center gap-sm pr-3.5 pl-lg macos:pl-20 max-snug:w-column-snug max-narrow:w-auto max-narrow:pr-1.5">
        {/* Short of room, the Current Group says more than the name of the app. */}
        <span className={`font-serif text-search font-bold max-narrow:hidden ${groups.length > 0 ? "max-snug:hidden" : ""}`}>{t.appName}</span>
        {groups.length > 0 ? <GroupSwitcher groups={groups} current={currentGroup} onSwitch={onGroup} /> : null}
        <span className="hidden max-narrow:block">
          <IconButton
            onCover
            icon="column"
            label={t.toggleColumn}
            aria-controls={COLUMN_ID}
            aria-expanded={columnOpen}
            // Keep the caret in the search field: the toggle answers what is shown now.
            onMouseDown={(event) => event.preventDefault()}
            onClick={onToggleColumn}
          />
        </span>
      </div>
      <nav className="flex flex-none gap-0.5 pr-md pl-xl max-snug:pl-xs">
        <IconButton onCover icon="back" label={t.back} keys={hintOf("back")} disabled={!canGoBack} onClick={() => onGo(-1)} />
        <IconButton onCover icon="forward" label={t.forward} keys={hintOf("forward")} disabled={!canGoForward} onClick={() => onGo(1)} />
      </nav>
      <div className="flex min-w-0 flex-1 items-center gap-sm pr-lg max-narrow:pr-sm">
        {children}
        <div className="ml-auto flex flex-none items-center gap-0.5">
          <CoverButton label={t.commands} icon="commands" keys={hintOf("palette")} opensDialog onClick={onCommands} />
          <CoverButton label={t.library} icon="library" pressed={view === "library"} onClick={() => onToggleView("library")} />
          <CoverButton label={t.settings} icon="settings" keys={hintOf("settings")} pressed={view === "settings"} onClick={() => onToggleView("settings")} />
        </div>
      </div>
    </header>
  );
}

/**
 * A labelled button on the cover band; only its icon where the band is short of room. The
 * way to the commands keeps its label longest: from there everything else can be reached.
 */
function CoverButton({
  label,
  icon,
  keys,
  pressed,
  opensDialog = false,
  onClick,
}: {
  label: string;
  icon: IconName;
  keys?: string;
  pressed?: boolean;
  opensDialog?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-tauri-drag-region="false"
      aria-label={label}
      aria-pressed={pressed}
      aria-haspopup={opensDialog ? "dialog" : undefined}
      aria-keyshortcuts={keys && ariaKeys(keys)}
      title={keys ? `${label} (${keys})` : label}
      // Keep the caret in the search field.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className="flex h-control flex-none items-center gap-1.5 rounded-sharp px-2.5 text-body whitespace-nowrap text-on-cover hover:bg-cover-edge active:translate-y-px aria-pressed:bg-cover-edge aria-pressed:shadow-[inset_0_-2px_0_var(--color-on-cover)] max-snug:px-1.5"
    >
      <span className={opensDialog ? "hidden max-tight:block" : undefined}>
        <Icon name={icon} />
      </span>
      <span className={opensDialog ? "max-tight:hidden" : "max-snug:hidden"}>{label}</span>
      {opensDialog && keys ? (
        <span className="text-on-cover-muted max-narrow:hidden">
          <Hint keys={keys} />
        </span>
      ) : null}
    </button>
  );
}

/** The Current Group: the whole Library or one of the reader's Groups. */
function GroupSwitcher({ groups, current, onSwitch }: { groups: Group[]; current: string | null; onSwitch: (group: string | null) => void }) {
  const { t } = useI18n();
  return (
    <span className="relative flex min-w-0 items-center">
      <select
        aria-label={t.currentGroup}
        title={t.currentGroup}
        value={current ?? ""}
        onChange={(event) => onSwitch(event.target.value === "" ? null : event.target.value)}
        className="h-control w-full min-w-0 appearance-none truncate rounded-sharp border border-cover-edge bg-transparent pr-6 pl-2.5 text-body text-on-cover hover:bg-cover-edge max-narrow:max-w-28 max-tight:max-w-20 [&>option]:bg-india-paper [&>option]:text-ink"
      >
        <option value="">{t.wholeLibrary}</option>
        {groups.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute right-1 text-on-cover-muted">
        <Icon name="chevron" />
      </span>
    </span>
  );
}
