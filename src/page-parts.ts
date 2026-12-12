export interface PageBlock {
  line: number;
  html: string;
}

export interface PageParts {
  shell: string;
  blocks: PageBlock[];
  tail: PageBlock;
  outline: string | null;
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
