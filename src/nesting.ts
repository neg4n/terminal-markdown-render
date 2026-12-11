import { Tokenizer } from "marked";
import type { Lexer, MarkedExtension, Tokens } from "marked";

// markdown-it's default maxNesting.
export const MAX_NESTING = 100;
// Each blockquote and list token keeps its source, and a nested one keeps it again at every level, so the memory
// the tokens hold grows with depth times length.
export const MAX_NESTED_SOURCE = 256_000_000;

export class NestingTooDeep extends Error {
  constructor() {
    super(`the document is nested more than ${MAX_NESTING} levels deep`);
    this.name = "NestingTooDeep";
  }
}

interface Nesting {
  depth: number;
  // The source length of every blockquote and list token lexed so far.
  source: number;
}

// Refuses a document whose blockquotes and lists nest more than MAX_NESTING deep, where marked recurses once per
// level: a quote whose line i carries i markers ran it out of memory, a list indented two more spaces per line took
// tens of seconds. marked creates a lexer per document, so the counts are kept per lexer.
export function nestingLimit(): MarkedExtension {
  const counts = new WeakMap<Lexer, Nesting>();
  function nested<T extends Tokens.Blockquote | Tokens.List>(
    lexer: Lexer,
    starts: boolean,
    lex: () => T | undefined,
  ): T | undefined {
    // marked tries the tokenizer on the content of every level, so only a source that starts one is a level.
    if (!starts) return lex();
    const nesting = counts.get(lexer) ?? { depth: 0, source: 0 };
    counts.set(lexer, nesting);
    nesting.depth += 1;
    try {
      if (nesting.depth > MAX_NESTING) throw new NestingTooDeep();
      const token = lex();
      if (token) nesting.source += token.raw.length;
      if (nesting.source > MAX_NESTED_SOURCE) throw new NestingTooDeep();
      return token;
    } finally {
      nesting.depth -= 1;
    }
  }
  return {
    tokenizer: {
      blockquote(src) {
        // The blockquote rule matches exactly where this does, and matching it reads the whole quote.
        const starts = this.rules.other.blockquoteStart.test(src);
        return nested(this.lexer, starts, () => Tokenizer.prototype.blockquote.call(this, src));
      },
      list(src) {
        const starts = this.rules.block.list.test(src);
        return nested(this.lexer, starts, () => Tokenizer.prototype.list.call(this, src));
      },
    },
  };
}
