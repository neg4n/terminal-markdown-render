import { blocksHtml, type PageParts } from "./page-parts";

export interface Patch {
  before: number[];
  notes: boolean;
  from: number;
  remove: number;
  html: string;
  lines: number[];
  tail: string | null;
  outline: string | null;
}

export type Plan = { kind: "reload" } | { kind: "patch"; patch: Patch };

export function changesNothing({ before, remove, html, lines, tail, outline }: Patch): boolean {
  return (
    remove === 0 &&
    html === "" &&
    tail === null &&
    outline === null &&
    lines.length === before.length &&
    lines.every((line, index) => line === before[index])
  );
}

const RELOAD: Plan = { kind: "reload" };

export function planUpdate(shown: PageParts, next: PageParts): Plan {
  if (!shown.patchable || !next.patchable || shown.shell !== next.shell) return RELOAD;
  if ((shown.outline === null) !== (next.outline === null)) return RELOAD;
  const old = shown.blocks;
  const fresh = next.blocks;
  let prefix = 0;
  while (prefix < old.length && prefix < fresh.length && old[prefix]?.html === fresh[prefix]?.html) prefix += 1;
  let suffix = 0;
  while (
    suffix < old.length - prefix &&
    suffix < fresh.length - prefix &&
    old[old.length - 1 - suffix]?.html === fresh[fresh.length - 1 - suffix]?.html
  ) {
    suffix += 1;
  }
  return {
    kind: "patch",
    patch: {
      before: [...old.map(({ line }) => line), shown.tail.line],
      notes: shown.tail.html !== "",
      from: prefix,
      remove: old.length - prefix - suffix,
      html: blocksHtml(fresh.slice(prefix, fresh.length - suffix)),
      lines: [...fresh.map(({ line }) => line), next.tail.line],
      tail: shown.tail.html === next.tail.html ? null : next.tail.html,
      outline: shown.outline === next.outline ? null : next.outline,
    },
  };
}
