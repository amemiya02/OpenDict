import { useMemo, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { useI18n } from "../i18n";
import { formatCount, formatSize } from "../lib/format";
import {
  cancelIndexing,
  indexLibrary,
  type Dictionary,
  type FailureReason,
  type Group,
  type Library,
  type LibraryChange,
  type LibraryFolder,
  type OpenFailure,
  type RegisterError,
} from "../lib/ipc";
import { useMessages } from "../lib/messages";
import { Button, Icon, Lead, Mark, Meta, NameForm, Note, PageHead, Section, Tabs, TextField } from "./kit";
import { useReorder } from "./useReorder";
import type { Catalogue } from "../i18n/en";
import { composing } from "../lib/text";

/** From this many Dictionaries on, the list can be filtered. */
const WORTH_FILTERING = 12;

const FAILURES_ID = "could-not-be-opened";

export interface LibraryActions {
  /** Whether the Library Folders are being scanned. */
  scanning: boolean;
  addFolder: () => void;
  removeFolder: (path: string) => void;
  rescan: () => void;
  change: (change: LibraryChange, news?: string) => Promise<Library | null>;
  /** Unlocks a Dictionary with a registration code; resolves to why not, or null when it opened. */
  register: (path: string, email: string, code: string) => Promise<RegisterError | null>;
}

/**
 * The Library: every Dictionary in one list, whose order and ticks are the whole Library's
 * or one Group's, whichever tab is chosen; then the Library Folders and the files in them
 * that could not be opened.
 */
export function LibraryPage({ library, actions }: { library: Library; actions: LibraryActions }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<string | null>(null);
  const [naming, setNaming] = useState<"new" | "rename" | null>(null);
  // The Group may be gone (deleted, or its making undone).
  const group = library.groups.find((g) => g.id === chosen) ?? null;
  const { dictionaries, groups, failures, folders } = library;
  const names = groups.map((g) => g.name);

  async function create(name: string) {
    setNaming(null);
    const made = await actions.change({ kind: "createGroup", name }, t.groupMade(name));
    setChosen(made?.groups.find((g) => g.name === name)?.id ?? null);
  }

  return (
    <article aria-busy={actions.scanning}>
      <PageHead
        title={t.library}
        actions={
          <>
            <Button onClick={actions.addFolder} disabled={actions.scanning}>
              {t.addFolder}
            </Button>
            <Button onClick={actions.rescan} disabled={actions.scanning || folders.length === 0}>
              {actions.scanning ? t.scanning : t.rescan}
            </Button>
          </>
        }
      >
        <Meta>{t.libraryCount(dictionaries.length)}</Meta>
        {failures.length > 0 ? (
          <a href={`#${FAILURES_ID}`} className="text-note text-text-secondary underline underline-offset-2 hover:text-text">
            {t.failedCount(failures.length)}
          </a>
        ) : null}
      </PageHead>

      <Indexing library={library} />

      {dictionaries.length === 0 ? (
        <EmptyLibrary />
      ) : (
        <div className="pt-lg">
          <Tabs
            label={t.groups}
            tabs={[{ key: null, name: t.wholeLibrary, count: dictionaries.length }, ...groups.map((g) => ({ key: g.id, name: g.name, count: g.dictionaries.length }))]}
            current={group?.id ?? null}
            onChoose={(key) => {
              setChosen(key);
              setNaming(null);
            }}
          >
            <Button quiet onClick={() => setNaming("new")}>
              {t.newGroup}
            </Button>
            {group ? (
              <span className="ml-auto flex">
                <Button quiet onClick={() => setNaming("rename")}>
                  {t.rename}
                </Button>
                <Button quiet onClick={() => void actions.change({ kind: "deleteGroup", id: group.id }, t.groupDeleted(group.name))}>
                  {t.delete}
                </Button>
              </span>
            ) : null}
          </Tabs>
          {naming === "new" ? (
            <NameForm label={t.groupName} taken={names} takenNote={t.groupNameTaken} submit={t.create} onSubmit={(name) => void create(name)} onCancel={() => setNaming(null)} />
          ) : naming === "rename" && group ? (
            <NameForm
              key={group.id}
              label={t.groupName}
              initial={group.name}
              taken={names}
              takenNote={t.groupNameTaken}
              submit={t.save}
              onSubmit={(name) => {
                setNaming(null);
                void actions.change({ kind: "renameGroup", id: group.id, name });
              }}
              onCancel={() => setNaming(null)}
            />
          ) : null}
          <DictionaryList key={group?.id ?? ""} dictionaries={dictionaries} group={group} change={actions.change} />
          <div className="pt-2.5">
            <Note>{group ? t.groupNote : t.libraryNote}</Note>
          </div>
        </div>
      )}

      {folders.length > 0 ? (
        <Section title={t.libraryFolders}>
          <ul>
            {folders.map((folder) => (
              <FolderRow key={folder.path} folder={folder} disabled={actions.scanning} onRemove={() => actions.removeFolder(folder.path)} />
            ))}
          </ul>
        </Section>
      ) : null}

      {failures.length > 0 ? (
        <Section title={t.failedToOpen} id={FAILURES_ID}>
          <ul>
            {failures.map((failure) => (
              <FailureRow key={failure.path} failure={failure} register={actions.register} />
            ))}
          </ul>
        </Section>
      ) : null}
    </article>
  );
}

/**
 * The Dictionaries in the order a list has them, each with its tick. For the whole Library
 * a tick enables a Dictionary; for a Group it puts it in the Group, and the Dictionaries
 * outside the Group follow its own. Shift-click ticks a run of them, the box in the head all.
 */
function DictionaryList({ dictionaries, group, change }: { dictionaries: Dictionary[]; group: Group | null; change: LibraryActions["change"] }) {
  const { t, locale } = useI18n();
  const [filter, setFilter] = useState("");
  /** The box last clicked: a shift-click ticks from there. */
  const anchor = useRef<string | null>(null);

  const { ordered, others } = useMemo(() => {
    if (!group) return { ordered: dictionaries, others: [] };
    const byId = new Map(dictionaries.map((dictionary) => [dictionary.id, dictionary]));
    return {
      ordered: group.dictionaries.flatMap((id) => byId.get(id) ?? []),
      others: dictionaries.filter((dictionary) => !group.dictionaries.includes(dictionary.id)),
    };
  }, [dictionaries, group]);
  const reorder = useReorder(
    ordered.map((dictionary) => dictionary.id),
    (id, before) => void change({ kind: "place", group: group?.id ?? null, id, before }, t.moved(dictionaries.find((d) => d.id === id)?.title ?? "")),
  );

  const wanted = filter.trim().toLowerCase();
  const passes = (dictionary: Dictionary) => dictionary.title.toLowerCase().includes(wanted);
  const shown = [...ordered.filter(passes), ...others.filter(passes)];
  const ticked = (dictionary: Dictionary) => (group ? group.dictionaries.includes(dictionary.id) : dictionary.enabled);
  const count = shown.filter(ticked).length;

  function tick(ids: string[], on: boolean) {
    const [title] = dictionaries.filter((dictionary) => dictionary.id === ids[0]).map((dictionary) => dictionary.title);
    const what = ids.length === 1 && title ? title : t.libraryCount(ids.length);
    if (group) void change({ kind: "setInGroup", group: group.id, ids, member: on }, on ? t.putInGroup(what, group.name) : t.takenOutOfGroup(what, group.name));
    else void change({ kind: "enable", ids, enabled: on }, on ? t.enabled(what) : t.disabled(what));
  }

  function clicked(dictionary: Dictionary, event: MouseEvent) {
    const from = shown.findIndex((d) => d.id === anchor.current);
    const to = shown.indexOf(dictionary);
    const on = !ticked(dictionary);
    const run = event.shiftKey && from >= 0 ? shown.slice(Math.min(from, to), Math.max(from, to) + 1) : [dictionary];
    anchor.current = dictionary.id;
    tick(run.filter((d) => ticked(d) !== on).map((d) => d.id), on);
  }

  const name = group ? t.inGroup : t.enable;
  const row = (dictionary: Dictionary, movable: boolean) => (
    <li
      key={dictionary.id}
      {...(movable ? reorder.row(dictionary.id) : {})}
      className={`relative flex min-h-line items-center gap-sm border-t border-hair hover:bg-hover data-dragged:opacity-45 data-[drop=after]:shadow-[inset_0_-2px_0_var(--rule)] data-[drop=before]:shadow-[inset_0_2px_0_var(--rule)] ${ticked(dictionary) && dictionary.enabled ? "" : "text-text-secondary"}`}
    >
      {movable && !wanted ? (
        <button
          type="button"
          aria-label={t.reorder(dictionary.title)}
          title={t.reorderHow}
          {...reorder.grip(dictionary.id)}
          className="grid h-row w-5 flex-none cursor-grab touch-none place-items-center rounded-sharp text-text-secondary hover:bg-shade hover:text-text active:cursor-grabbing"
        >
          <Icon name="grip" />
        </button>
      ) : (
        <span className="w-5 flex-none" />
      )}
      <input
        type="checkbox"
        aria-label={name(dictionary.title, group?.name ?? "")}
        checked={ticked(dictionary)}
        onChange={() => {}}
        onClick={(event) => clicked(dictionary, event)}
        className="m-0 size-3.75 flex-none accent-(--ink)"
      />
      <Mark title={dictionary.title} />
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5" title={dictionary.path}>
        <b className="font-semibold">{dictionary.title}</b>
        <span className="text-note text-text-secondary">
          {dictionary.index.state === "pending" ? t.notIndexed : dictionary.index.state === "failed" ? t.indexFailed(dictionary.index.detail) : group && !dictionary.enabled ? t.offInLibrary : null}
        </span>
      </span>
      <span className="w-20 flex-none text-right tabular-nums max-narrow:hidden">{formatCount(dictionary.entryCount, locale)}</span>
      <span className="w-20 flex-none pr-xs text-right tabular-nums max-narrow:hidden">{formatSize(dictionary.size, locale)}</span>
    </li>
  );

  return (
    <div className="text-body">
      <div className="flex min-h-line items-center gap-sm text-label text-text-secondary">
        <span className="w-5 flex-none" />
        <input
          type="checkbox"
          aria-label={group ? t.allInGroup(group.name) : t.enableAll}
          checked={shown.length > 0 && count === shown.length}
          ref={(box) => {
            if (box) box.indeterminate = count > 0 && count < shown.length;
          }}
          onChange={() => {
            const on = count < shown.length;
            tick(shown.filter((d) => ticked(d) !== on).map((d) => d.id), on);
          }}
          className="m-0 size-3.75 flex-none accent-(--ink)"
        />
        {dictionaries.length >= WORTH_FILTERING ? (
          <input
            type="search"
            aria-label={t.filterDictionaries}
            placeholder={t.filterDictionaries}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || filter === "" || composing(event)) return;
              event.preventDefault();
              setFilter("");
            }}
            className="h-row w-55 min-w-0 rounded-sharp border border-field-rule bg-transparent px-sm text-body text-text placeholder:text-text-secondary focus-visible:border-rule focus-visible:outline-1"
          />
        ) : null}
        <span className="ml-auto w-20 flex-none text-right max-narrow:hidden">{t.columnEntries}</span>
        <span className="w-20 flex-none pr-xs text-right max-narrow:hidden">{t.columnSize}</span>
      </div>
      <ol data-reorder="" aria-label={group?.name ?? t.dictionaries} className="border-b border-hair">
        {ordered.filter(passes).map((dictionary) => row(dictionary, true))}
      </ol>
      {group && ordered.length === 0 ? <Lead quiet>{t.groupEmpty}</Lead> : null}
      {others.some(passes) ? (
        <>
          <h3 className="flex h-line items-end pb-1.5 text-label text-text-secondary">{t.notInGroup}</h3>
          <ul aria-label={t.notInGroup} className="border-b border-hair">
            {others.filter(passes).map((dictionary) => row(dictionary, false))}
          </ul>
        </>
      ) : null}
      {shown.length === 0 && wanted ? <Lead quiet>{t.noDictionaryMatches}</Lead> : null}
    </div>
  );
}

/** Indexing in progress, or the Dictionaries that wait for it. */
function Indexing({ library }: { library: Library }) {
  const { t } = useI18n();
  const { attempt } = useMessages();
  const { indexing } = library;
  const waiting = library.dictionaries.filter((dictionary) => dictionary.index.state === "pending").length;
  if (!indexing && waiting === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 pt-md text-label text-text-secondary">
      {indexing ? (
        <>
          <IndexingProgress indexing={indexing} />
          <Button quiet onClick={() => void attempt(cancelIndexing())}>
            {t.stopIndexing}
          </Button>
        </>
      ) : (
        <>
          <span>{t.notIndexedCount(waiting)}</span>
          <Button onClick={() => void attempt(indexLibrary())}>{t.indexNow}</Button>
        </>
      )}
    </div>
  );
}

/** Which Dictionary is being indexed, and how far. */
export function IndexingProgress({ indexing }: { indexing: NonNullable<Library["indexing"]> }) {
  const { t, locale } = useI18n();
  const share = indexing.total > 0 ? Math.min(indexing.done / indexing.total, 1) : 0;
  const label = t.indexing(indexing.title);
  return (
    <span className="flex min-w-0 items-center gap-md">
      <span className="min-w-0 truncate">
        {label} · {new Intl.NumberFormat(locale, { style: "percent" }).format(share)}
        {indexing.waiting > 0 ? ` · ${t.indexingWaiting(indexing.waiting)}` : null}
      </span>
      <progress
        aria-label={label}
        value={indexing.done}
        max={Math.max(indexing.total, 1)}
        className="h-1 w-32 flex-none appearance-none border-0 bg-shade [&::-webkit-progress-bar]:bg-shade [&::-webkit-progress-value]:bg-text"
      />
    </span>
  );
}

function FolderRow({ folder, disabled, onRemove }: { folder: LibraryFolder; disabled: boolean; onRemove: () => void }) {
  const { t } = useI18n();
  return (
    <li className="flex items-center gap-3.5 border-b border-hair py-1">
      <div className="min-w-0 flex-1">
        <code className="font-sans select-text [overflow-wrap:anywhere]">{folder.path}</code>{" "}
        <span className="pl-sm text-note text-text-secondary">{folder.problem ? t.folderUnreadable(folder.problem) : t.dictionaryFiles(folder.dictionaryCount)}</span>
        {folder.unreadable.map((path) => (
          <Note key={path}>{t.subfolderUnreadable(path)}</Note>
        ))}
      </div>
      <Button quiet aria-label={t.removeFolder(folder.path)} disabled={disabled} onClick={onRemove}>
        {t.remove}
      </Button>
    </li>
  );
}

/** One file that could not be opened. One that waits for its registration code offers a form for it. */
function FailureRow({ failure, register }: { failure: OpenFailure; register: LibraryActions["register"] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const locked = failure.reason.kind === "needsRegistrationCode" || failure.reason.kind === "wrongRegistrationCode";
  return (
    <li className="border-b border-hair py-1">
      <div className="flex min-h-row items-center gap-3.5">
        <p className="min-w-0 flex-1">
          <code className="mr-3.5 font-sans select-text [overflow-wrap:anywhere]">{failure.path}</code>
          <span className="text-note text-text-secondary">{describeFailure(t, failure.reason)}</span>
        </p>
        {locked && !open ? (
          <Button aria-label={t.enterCodeFor(failure.path)} onClick={() => setOpen(true)}>
            {t.enterCode}
          </Button>
        ) : null}
      </div>
      {locked && open ? <RegistrationForm path={failure.path} register={register} onCancel={() => setOpen(false)} /> : null}
    </li>
  );
}

/** Spaces and dashes are allowed for readability; what is left must be 32 hex digits. */
function wellFormedCode(code: string): boolean {
  return /^[0-9a-f]{32}$/i.test(code.replace(/[\s-]/g, ""));
}

/** The registration code and e-mail for one Dictionary. Nothing typed here is kept unless it unlocks it. */
function RegistrationForm({ path, register, onCancel }: { path: string; register: LibraryActions["register"]; onCancel: () => void }) {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (code.trim() !== "" && !wellFormedCode(code)) {
      setProblem(t.registrationMalformed);
      return;
    }
    setProblem(null);
    setTrying(true);
    const error = await register(path, email.trim(), code.trim());
    setTrying(false);
    if (error) setProblem(error.kind === "wrongCode" ? t.registrationWrong : error.kind === "codeNeeded" ? t.registrationCodeNeeded : t.didNotWork(error.detail));
  }

  return (
    <form onSubmit={(event) => void submit(event)} aria-label={t.enterCodeFor(path)} className="flex flex-col gap-1.5 py-1.5">
      <div className="flex flex-wrap items-end gap-1.5">
        <TextField label={t.registrationEmail} inputMode="email" autoComplete="email" required autoFocus value={email} onChange={(event) => setEmail(event.target.value)} className="w-60" />
        <TextField label={t.registrationCode} value={code} onChange={(event) => setCode(event.target.value)} className="w-75 tabular-nums" />
        <Button type="submit" disabled={trying}>
          {t.unlock}
        </Button>
        <Button quiet onClick={onCancel}>
          {t.cancel}
        </Button>
      </div>
      {problem ? <Note alert>{problem}</Note> : null}
      <Note>{t.registrationHint}</Note>
    </form>
  );
}

/** What an empty Library says: how to add a Library Folder. */
export function EmptyLibrary({ onAddFolder }: { onAddFolder?: () => void }) {
  const { t } = useI18n();
  return (
    <div className="max-w-measure">
      <Lead>{t.emptyLibrary}</Lead>
      <p className="pb-md text-text-secondary">{t.emptyLibraryHow}</p>
      {onAddFolder ? <Button onClick={onAddFolder}>{t.addFolder}</Button> : null}
    </div>
  );
}

function describeFailure(t: Catalogue, reason: FailureReason): string {
  switch (reason.kind) {
    case "unreadable":
      return t.reasonUnreadable(reason.detail);
    case "notADictionary":
      return t.reasonNotADictionary;
    case "unsupportedVersion":
      return t.reasonUnsupportedVersion(reason.detail);
    case "damaged":
      return t.reasonDamaged;
    case "needsRegistrationCode":
      return t.reasonNeedsRegistrationCode;
    case "wrongRegistrationCode":
      return t.reasonWrongRegistrationCode;
    case "unsupported":
      return t.reasonUnsupported(reason.detail);
  }
}
