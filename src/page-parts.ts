// A rendered page split where a save can change it on its own: the shell around the document, the document's
// top-level blocks, its footnotes, and the entries of its outline. Joining the parts gives the page.

// A top-level block, or the top-level blocks a raw element spans from the one that opens it to the one that closes it.
export interface PageBlock {
  // The block's 1-based source line, which its <!--line:N--> marker carries.
  line: number;
  // What follows the block's marker up to the next marker outside it: the markers of the blocks it spans are part of
  // its HTML.
  html: string;
}

export interface PageParts {
  // The page without the parts below, with BLOCKS, TAIL and, when the page has an outline, OUTLINE where they go.
  shell: string;
  blocks: PageBlock[];
  // The footnotes section, then the end marker with the line count + 1. When the page is not patchable, the whole
  // document stands in `html` and `blocks` is empty.
  tail: PageBlock;
  // The entries of the outline's list, or null when the page has no outline.
  outline: string | null;
  // Whether each block's HTML reads the same on its own as in the page, so that blocks can be replaced one by one:
  // the document's raw HTML is simply balanced.
  patchable: boolean;
}

export const BLOCKS = "\u0000blocks\u0000";
export const TAIL = "\u0000tail\u0000";
export const OUTLINE = "\u0000outline\u0000";
const PLACEHOLDER = /\u0000(?:blocks|tail|outline)\u0000/g;

export function markerHtml(line: number): string {
  return `<!--line:${line}-->`;
}

export function blocksHtml(blocks: readonly PageBlock[]): string {
  return blocks.map(({ line, html }) => markerHtml(line) + html).join("");
}

export function joinParts({ shell, blocks, tail, outline }: PageParts): string {
  return shell.replace(PLACEHOLDER, (placeholder) => {
    if (placeholder === BLOCKS) return blocksHtml(blocks);
    if (placeholder === TAIL) return tail.html + markerHtml(tail.line);
    return outline ?? "";
  });
}
