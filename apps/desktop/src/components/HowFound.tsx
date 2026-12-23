import { useI18n } from "../i18n";
import type { Column } from "../lib/lookup";

/** How the suggestions answer the query, where they are not simply its matches. */
export function HowFound({ column: { lemma, near, miss, items } }: { column: Column }) {
  const { t } = useI18n();
  if (lemma) {
    return (
      <>
        {t.lemmatized} <b>{lemma.from}</b> → <b>{lemma.to}</b>
      </>
    );
  }
  return near ? t.nearNote : miss && items.length > 0 ? t.missNote : null;
}
