import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { elsewhere, type Answers, type Elsewhere, type Group, type Suggestion } from "../lib/ipc";
import { quietly } from "../lib/quietly";
import { wildcardHint } from "../lib/wildcard";
import { Unread } from "./EntryPage";
import { Button, Lead, Meta, PageHead, WordList } from "./kit";

/** How many of the headwords that follow a miss the page offers. */
const NEXT_SHOWN = 40;

/**
 * The page when nothing was found: it says so and lists the headwords that follow where
 * the word would stand, so a miss is never a dead end. `children` are the other ways on.
 */
export function MissingPage({
  query,
  next,
  failures,
  compact = false,
  onSearch,
  children,
}: {
  query: string;
  next: Suggestion[];
  failures: Answers["failures"];
  compact?: boolean;
  onSearch: (text: string) => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <article>
      <PageHead title={query} compact={compact}>
        <Meta>{t.notFoundMeta}</Meta>
      </PageHead>
      <Lead>{t.notFound(query)}</Lead>
      {children}
      <WordList heading={t.nextInIndex} words={next.slice(0, NEXT_SHOWN).map((item) => item.headword)} onPick={onSearch} />
      <Unread failures={failures} />
    </article>
  );
}

/** The main window's ways on from a miss: another Group that has the word, and a pattern to try. */
export function WaysOn({
  query,
  groups,
  currentGroup,
  onGoTo,
  onSearch,
}: {
  query: string;
  groups: Group[];
  currentGroup: string | null;
  /** Makes `group` current (null: the whole Library) and looks `headword` up there. */
  onGoTo: (group: string | null, headword: string) => void;
  onSearch: (text: string) => void;
}) {
  const { t } = useI18n();
  const pattern = wildcardHint(query);
  const [found, setFound] = useState<{ query: string; group: string | null; where: Elsewhere | null } | null>(null);
  useEffect(() => {
    let stale = false;
    void quietly(elsewhere(query), "the page already says there is no match").then((where) => {
      if (!stale && where !== undefined) setFound({ query, group: currentGroup, where });
    });
    return () => {
      stale = true;
    };
  }, [query, currentGroup]);
  // Only the answer for this query in this Group counts.
  const where = found?.query === query && found.group === currentGroup ? found.where : null;
  const name = where && (where.group === null ? t.wholeLibrary : groups.find((group) => group.id === where.group)?.name);
  return (
    <div className="flex max-w-measure flex-wrap items-center gap-x-2.5 gap-y-sm text-text-secondary">
      {where && name ? <Button onClick={() => onGoTo(where.group, where.headword)}>{t.inGroupElsewhere(name, where.headword)}</Button> : null}
      <span>{t.wildcardTip}</span>
      <Button onClick={() => onSearch(pattern)}>
        {t.tryPattern} <b className="font-serif">{pattern}</b>
      </Button>
    </div>
  );
}
