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

export type Unpatchable = "a page is one whole document" | "the page shell differs" | "the outline came or went";

export type Plan = { kind: "reload"; because: Unpatchable } | { kind: "patch"; patch: Patch };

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

function reload(because: Unpatchable): Plan {
  return { kind: "reload", because };
}

export function planUpdate(shown: PageParts, next: PageParts): Plan {
  if (shown.kind !== "patchable" || next.kind !== "patchable") return reload("a page is one whole document");
  if (shown.shell !== next.shell) return reload("the page shell differs");
  if ((shown.outline === null) !== (next.outline === null)) return reload("the outline came or went");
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
