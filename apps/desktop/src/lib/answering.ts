import type { Dictionary, Library } from "./ipc";

/** The enabled Dictionaries Lookups run against, in order: the Current Group's, or the whole Library's. */
export function answering({ dictionaries, groups, currentGroup }: Library): Dictionary[] {
  const enabled = dictionaries.filter((dictionary) => dictionary.enabled);
  const group = groups.find((g) => g.id === currentGroup);
  return group ? group.dictionaries.flatMap((id) => enabled.find((dictionary) => dictionary.id === id) ?? []) : enabled;
}

export const isReady = ({ index }: Dictionary) => index.state === "ready";

/** The same for as long as the same Dictionaries answer, in the same order. */
export function answeringKey(library: Library): string {
  return answering(library)
    .filter(isReady)
    .map((dictionary) => dictionary.id)
    .join(" ");
}
