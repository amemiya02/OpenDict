import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { LANGUAGES, useI18n } from "../i18n";
import { TEXT_SIZES, useAppearance, ZOOM, zoomStep } from "../lib/appearance";
import {
  chooseFolder,
  getDataDirectory,
  getMiniSettings,
  moveDataDirectory,
  setShortcut,
  setWatchClipboard,
  switchDataDirectory,
  type AppearanceChange,
  type DataDirectory,
  type DataDirectoryError,
  type MiniSettings,
  type ShortcutRole,
} from "../lib/ipc";
import { hintOf } from "../lib/keymap";
import { useMessages } from "../lib/messages";
import { reloadInterface } from "../lib/reload";
import { acceleratorOf, isModifier, shortcutLabel } from "../lib/accelerator";
import { Button, IconButton, Note, PageHead, Section } from "./kit";

/** The parts of the page that can be gone to, by their elements' ids. */
export type SettingsSection = "mini-window" | "your-data";

/** The settings: how the page reads, the Mini Window, and where the reader's data is. */
export function SettingsPage({
  at,
  onAppearance,
}: {
  /** The part to go to, if not the top. */
  at: { section: SettingsSection | null };
  onAppearance: (change: AppearanceChange) => void;
}) {
  const { t } = useI18n();
  useEffect(() => {
    if (!at.section) return;
    const element = document.getElementById(at.section);
    element?.scrollIntoView?.({ block: "start" });
    element?.focus({ preventScroll: true });
  }, [at]);
  return (
    <article className="max-w-measure">
      <PageHead title={t.settings} />
      <Reading onChange={onAppearance} />
      <MiniWindow />
      <YourData />
    </article>
  );
}

/** One setting: its name, then what sets it. */
function Setting({ label, note, children }: { label: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex min-h-line items-baseline gap-3.5 border-b border-hair py-1.5 max-narrow:flex-col max-narrow:gap-1">
      <span className="w-37 flex-none text-text-secondary">{label}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1">{children}</div>
        {note ? <Note>{note}</Note> : null}
      </div>
    </div>
  );
}

function Choices<Value extends string>({
  name,
  value,
  choices,
  onChoose,
}: {
  name: string;
  value: Value;
  choices: readonly { value: Value; label: string; lang?: string }[];
  onChoose: (value: Value) => void;
}) {
  return choices.map((choice) => (
    <label key={choice.value} lang={choice.lang} className="flex items-center gap-1.5">
      <input type="radio" name={name} checked={choice.value === value} onChange={() => onChoose(choice.value)} />
      {choice.label}
    </label>
  ));
}

/** − value +, set around the value in tabular figures. */
function Stepper({ value, down, up }: { value: string; down: StepProps; up: StepProps }) {
  return (
    <span className="flex flex-none items-center gap-1">
      <IconButton icon="minus" {...down} />
      <span className="min-w-12 text-center tabular-nums">{value}</span>
      <IconButton icon="plus" {...up} />
    </span>
  );
}

interface StepProps {
  label: string;
  keys?: string;
  disabled: boolean;
  onClick: () => void;
}

function Reading({ onChange }: { onChange: (change: AppearanceChange) => void }) {
  const { t } = useI18n();
  const { language, theme, textSize, zoom, allAsAuthored } = useAppearance().appearance;
  return (
    <Section title={t.reading}>
      <Setting label={t.interfaceLanguage}>
        <Choices
          name="language"
          value={language ?? ""}
          choices={[{ value: "", label: t.followSystem }, ...LANGUAGES.map(([value, label]) => ({ value, label, lang: value }))]}
          onChoose={(chosen) => onChange({ language: chosen === "" ? null : chosen })}
        />
      </Setting>
      <Setting label={t.theme}>
        <Choices
          name="theme"
          value={theme}
          choices={[
            { value: "system", label: t.followSystem },
            { value: "light", label: t.light },
            { value: "dark", label: t.dark },
          ]}
          onChoose={(chosen) => onChange({ theme: chosen })}
        />
      </Setting>
      <Setting label={t.darkEntries} note={t.allAsAuthoredNote}>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={allAsAuthored} onChange={(event) => onChange({ allAsAuthored: event.target.checked })} />
          {t.allAsAuthored}
        </label>
      </Setting>
      <Setting label={t.textSize} note={t.textSizeNote}>
        <Stepper
          value={t.pixels(textSize)}
          down={{ label: t.smallerText, disabled: textSize <= TEXT_SIZES.min, onClick: () => onChange({ textSize: textSize - 1 }) }}
          up={{ label: t.largerText, disabled: textSize >= TEXT_SIZES.max, onClick: () => onChange({ textSize: textSize + 1 }) }}
        />
      </Setting>
      <Setting label={t.zoom}>
        <Stepper
          value={t.percent(zoom)}
          down={{ label: t.zoomOut, keys: hintOf("zoomOut"), disabled: zoom <= ZOOM.min, onClick: () => onChange({ zoom: zoomStep(zoom, -1) }) }}
          up={{ label: t.zoomIn, keys: hintOf("zoomIn"), disabled: zoom >= ZOOM.max, onClick: () => onChange({ zoom: zoomStep(zoom, 1) }) }}
        />
        <Button quiet keys={hintOf("zoomReset")} disabled={zoom === 100} onClick={() => onChange({ zoom: 100 })}>
          {t.zoomReset}
        </Button>
      </Setting>
    </Section>
  );
}

/** The two global shortcuts, each changed by pressing the new one or turned off, and clipboard watching. */
function MiniWindow() {
  const { t } = useI18n();
  const { attempt } = useMessages();
  const [settings, setSettings] = useState<MiniSettings | null>(null);
  const [recording, setRecording] = useState<ShortcutRole | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => {
    void attempt(getMiniSettings()).then((loaded) => {
      if (loaded) setSettings(loaded);
    });
  }, [attempt]);

  async function change(asked: Promise<MiniSettings>) {
    const next = await attempt(asked);
    if (next) setSettings(next);
  }

  function record(role: ShortcutRole | null) {
    setRecording(role);
    setHint(null);
  }

  function keyDown(role: ShortcutRole, event: KeyboardEvent<HTMLButtonElement>) {
    if (recording !== role || event.key === "Tab") return; // Tab moves on, which ends it
    event.preventDefault();
    event.stopPropagation();
    if (isModifier(event.key)) return; // the rest of the shortcut is still coming
    const accelerator = acceleratorOf(event.nativeEvent);
    if (accelerator) {
      record(null);
      void change(setShortcut(role, accelerator));
    } else if (event.key === "Escape") record(null);
    else setHint(t.shortcutNeedsModifier);
  }

  const shortcut = (role: ShortcutRole, name: string) => {
    const accelerator = settings?.[role] ?? null;
    const note = recording === role ? hint : settings?.unavailable.includes(role) ? t.shortcutUnavailable : null;
    return (
      <Setting label={name} note={note}>
        <Button
          aria-label={t.changeShortcut(name)}
          pressed={recording === role}
          onClick={() => record(recording === role ? null : role)}
          onKeyDown={(event) => keyDown(role, event)}
          onBlur={() => setRecording((now) => (now === role ? null : now))}
        >
          {recording === role ? t.pressShortcut : accelerator ? shortcutLabel(accelerator) : t.shortcutOff}
        </Button>
        {accelerator ? (
          <Button quiet aria-label={t.turnOffShortcut(name)} onClick={() => void change(setShortcut(role, null))}>
            {t.turnOff}
          </Button>
        ) : null}
      </Setting>
    );
  };

  return (
    <Section title={t.miniWindow} id={"mini-window" satisfies SettingsSection}>
      <div className="py-sm">
        <Note>{t.miniSettingsHow}</Note>
        <Note>{t.miniKeepsRunning(hintOf("quit"))}</Note>
      </div>
      {settings ? (
        <>
          {shortcut("lookUpSelection", t.lookUpSelectionShortcut)}
          {shortcut("showMainWindow", t.showMainWindowShortcut)}
          <Setting label={t.clipboard} note={settings.problem}>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={settings.watchClipboard} onChange={(event) => void change(setWatchClipboard(event.target.checked))} />
              {t.watchClipboard}
            </label>
          </Setting>
        </>
      ) : null}
    </Section>
  );
}

/**
 * Where the reader's data is kept, and moving it (for example into a synced folder). A
 * folder that already holds OpenDict data is offered for use instead, which is how a
 * second computer takes up synced data; the interface then loads afresh from it.
 */
function YourData() {
  const { t } = useI18n();
  const { attempt, say } = useMessages();
  const [directory, setDirectory] = useState<DataDirectory | null>(null);
  const [working, setWorking] = useState(false);
  /** A folder holding OpenDict data, offered for use instead of moving into it. */
  const [offered, setOffered] = useState<string | null>(null);
  const offer = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void attempt(getDataDirectory()).then((found) => {
      if (found) setDirectory(found);
    });
  }, [attempt]);
  useEffect(() => {
    if (offered) offer.current?.querySelector("button")?.focus();
  }, [offered]);

  async function pick(then: (path: string) => Promise<void>) {
    setOffered(null);
    const path = await attempt(chooseFolder());
    if (!path) return;
    setWorking(true);
    await then(path);
    setWorking(false);
  }

  async function adopt(path: string) {
    try {
      await switchDataDirectory(path);
      reloadInterface();
    } catch (error) {
      say({ text: t.dataNotUsed(path, (error as DataDirectoryError).detail), problem: true });
    }
  }

  async function move(path: string) {
    try {
      setDirectory(await moveDataDirectory(path));
      say({ text: t.dataMoved(path) });
    } catch (error) {
      const failure = error as DataDirectoryError;
      if (failure.kind === "holdsData") setOffered(failure.detail);
      else say({ text: t.dataNotMoved(directory!.path, failure.detail), problem: true });
    }
  }

  return (
    <Section title={t.yourData} id={"your-data" satisfies SettingsSection}>
      {directory ? (
        <Setting label={t.dataDirectory} note={directory.problem ? null : t.dataDirectoryNote}>
          <code className="min-w-0 font-sans select-text [overflow-wrap:anywhere]">{directory.path}</code>
          {directory.problem ? (
            <>
              <Note alert>{t.dataMissing}</Note>
              <Button disabled={working} onClick={() => void pick(adopt)}>
                {t.chooseDataFolder}
              </Button>
            </>
          ) : (
            <Button disabled={working} onClick={() => void pick(move)}>
              {working ? t.movingData : t.moveData}
            </Button>
          )}
          {offered ? (
            <div ref={offer} className="flex basis-full flex-wrap items-center gap-1.5">
              <Note>{t.dataHeldThere(offered)}</Note>
              <Button onClick={() => void adopt(offered)}>{t.useThatData}</Button>
              <Button quiet onClick={() => setOffered(null)}>
                {t.cancel}
              </Button>
            </div>
          ) : null}
        </Setting>
      ) : null}
    </Section>
  );
}
