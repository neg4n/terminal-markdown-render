import { blocksHtml, type PageParts } from "./page-parts";

export interface Patch {
  shownLines: number[];
  shownHasNotes: boolean;
  firstBlock: number;
  removedBlocks: number;
  blocksHtml: string;
  nextLines: number[];
  notesHtml: string | null;
  outlineHtml: string | null;
}

export type Unpatchable = "a page is one whole document" | "the page shell differs" | "the outline came or went";

export type Plan = { kind: "reload"; because: Unpatchable } | { kind: "patch"; patch: Patch };

export function changesNothing(patch: Patch): boolean {
  const { shownLines, nextLines } = patch;
  return (
    patch.removedBlocks === 0 &&
    patch.blocksHtml === "" &&
    patch.notesHtml === null &&
    patch.outlineHtml === null &&
    nextLines.length === shownLines.length &&
    nextLines.every((line, index) => line === shownLines[index])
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
      shownLines: [...old.map(({ line }) => line), shown.tail.line],
      shownHasNotes: shown.tail.html !== "",
      firstBlock: prefix,
      removedBlocks: old.length - prefix - suffix,
      blocksHtml: blocksHtml(fresh.slice(prefix, fresh.length - suffix)),
      nextLines: [...fresh.map(({ line }) => line), next.tail.line],
      notesHtml: shown.tail.html === next.tail.html ? null : next.tail.html,
      outlineHtml: shown.outline === next.outline ? null : next.outline,
    },
  };
}
