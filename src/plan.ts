import { blocksHtml, type PageParts } from "./page-parts";

// What turns the page on screen into the new one: remove `remove` blocks from index `from`, insert `html`, the new
// blocks in between with their markers, in their place, then give the markers, the end marker last, the lines in
// `lines`. `tail` and `outline` are the new footnotes section and outline entries, or null when they are unchanged.
// `before` is the lines of the markers on screen and `notes` whether it has a footnotes section, for the page to
// check that it is the page the patch was planned against.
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

// Whether the patch leaves the page as it is.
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

// A patch when only the blocks, the footnotes and the outline's entries differ. A page that gets or loses its
// outline has another shell, as one that gets its first code block or formula. Blocks are compared by their HTML
// alone: a line added above a block moves its line, which the renumbering sets.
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
