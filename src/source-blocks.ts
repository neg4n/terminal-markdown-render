import type { Token } from "marked";

export interface SourceBlock {
  line: number;
  tokens: Token[];
}

export function sourceBlocks(tokens: readonly Token[]): { blocks: SourceBlock[]; endLine: number } {
  const leadingSpace = spaceBeforeFirstBlock(tokens);
  let line = 1;
  for (const token of leadingSpace) line += newlines(token.raw);
  const blocks: SourceBlock[] = [];
  for (const token of tokens.slice(leadingSpace.length)) {
    const previous = blocks.at(-1);
    if (token.type === "space" || previous?.line === line) previous?.tokens.push(token);
    else blocks.push({ line, tokens: [token] });
    line += newlines(token.raw);
  }
  const last = tokens.at(-1);
  return { blocks, endLine: last && !last.raw.endsWith("\n") ? line + 1 : line };
}

function spaceBeforeFirstBlock(tokens: readonly Token[]): readonly Token[] {
  const first = tokens.findIndex((token) => token.type !== "space");
  return first < 0 ? tokens : tokens.slice(0, first);
}

function newlines(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}
