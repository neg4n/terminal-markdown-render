export interface PageBlock {
  line: number;
  html: string;
}

interface PageFrame {
  shell: string;
  outline: string | null;
}

export interface PatchableParts extends PageFrame {
  kind: "patchable";
  blocks: PageBlock[];
  tail: PageBlock;
}

export interface WholePage extends PageFrame {
  kind: "whole";
  html: string;
  endLine: number;
}

export type PageParts = PatchableParts | WholePage;

export const BLOCKS = "\u0000blocks\u0000";
export const TAIL = "\u0000tail\u0000";
export const OUTLINE = "\u0000outline\u0000";
const PLACEHOLDER = /\u0000(?:blocks|tail|outline)\u0000/g;

export const LINE_MARKER = "line:";

export function markerHtml(line: number): string {
  return `<!--${LINE_MARKER}${line}-->`;
}

export function blocksHtml(blocks: readonly PageBlock[]): string {
  return blocks.map(({ line, html }) => markerHtml(line) + html).join("");
}

export function joinParts(parts: PageParts): string {
  return parts.shell.replace(PLACEHOLDER, (placeholder) => {
    if (placeholder === OUTLINE) return parts.outline ?? "";
    if (parts.kind === "whole") return placeholder === BLOCKS ? "" : parts.html + markerHtml(parts.endLine);
    return placeholder === BLOCKS ? blocksHtml(parts.blocks) : parts.tail.html + markerHtml(parts.tail.line);
  });
}
