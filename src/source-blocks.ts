import type { Token } from "marked";

export interface SourceBlock {
  line: number;
  tokens: Token[];
}

export function sourceBlocks(tokens: readonly Token[]): { blocks: SourceBlock[]; endLine: number } {
  const blocks: SourceBlock[] = [];
  let line = 1;
  for (const token of tokens) {
    if (token.type !== "space") blocks.push({ line, tokens: [] });
    // marked writes a space token as "", so the space tokens before the first block can be left out.
    blocks.at(-1)?.tokens.push(token);
    line += newlines(token.raw);
  }
  const last = tokens.at(-1);
  return { blocks, endLine: last && !last.raw.endsWith("\n") ? line + 1 : line };
}

function newlines(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}
