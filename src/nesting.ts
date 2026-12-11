import { Tokenizer } from "marked";
import type { Lexer, MarkedExtension, Tokens } from "marked";

// markdown-it's default maxNesting.
export const MAX_NESTING = 100;
// Each blockquote and list token keeps its source, and a nested one keeps it again at every level, so the memory
// the tokens hold grows with depth times length.
export const MAX_NESTED_SOURCE = 256_000_000;

export class NestingTooDeep extends Error {
  constructor() {
    super("the document is nested too deeply");
    this.name = "NestingTooDeep";
  }
}

interface Nesting {
  depth: number;
  // The source length of every blockquote and list token lexed so far, and of every source marked's blockquote
  // tokenizer handed to a tokenizer itself.
  source: number;
  // The source the lexer's blockTokens is trying the block tokenizers on.
  trying: string | undefined;
}

export interface NestingLimit {
  extension: MarkedExtension;
  // Runs `lex`, which lexes the content of a footnote definition, one level deeper.
  level<T>(lexer: Lexer, lex: () => T): T;
}

// Refuses a document whose blockquotes, lists and footnote definitions nest more than MAX_NESTING deep, where
// marked recurses once per level: a quote whose line i carries i markers ran it out of memory, a list indented two
// more spaces per line took tens of seconds. It also refuses one whose nested tokens hold more than `maxSource`
// characters together. marked creates a lexer per document, so the counts are kept per lexer.
export function nestingLimit(maxSource = MAX_NESTED_SOURCE): NestingLimit {
  const counts = new WeakMap<Lexer, Nesting>();
  function nestingOf(lexer: Lexer): Nesting {
    const nesting = counts.get(lexer) ?? { depth: 0, source: 0, trying: undefined };
    counts.set(lexer, nesting);
    return nesting;
  }
  function charge(nesting: Nesting, length: number): void {
    nesting.source += length;
    if (nesting.source > maxSource) throw new NestingTooDeep();
  }
  function level<T>(lexer: Lexer, lex: () => T): T {
    const nesting = nestingOf(lexer);
    nesting.depth += 1;
    try {
      if (nesting.depth > MAX_NESTING) throw new NestingTooDeep();
      return lex();
    } finally {
      nesting.depth -= 1;
    }
  }
  function nested<T extends Tokens.Blockquote | Tokens.List>(
    lexer: Lexer,
    src: string,
    starts: boolean,
    lex: () => T | undefined,
  ): T | undefined {
    // marked tries the tokenizer on the content of every level, so only a source that starts one is a level.
    if (!starts) return lex();
    const nesting = nestingOf(lexer);
    // marked's blockquote tokenizer hands a lazy continuation line, with the rest of the quote, to the list or
    // blockquote tokenizer itself instead of through blockTokens: once per such line.
    if (nesting.trying !== src) charge(nesting, src.length);
    return level(lexer, () => {
      const token = lex();
      if (token) charge(nesting, token.raw.length);
      return token;
    });
  }
  // marked tries every block tokenizer at the start of every block, so a source whose first mark rules out a quote
  // and a list goes straight to marked's tokenizer.
  const extension: MarkedExtension = {
    extensions: [
      {
        // Matches nothing. marked tries the block extensions first at each place blockTokens reads from. Only a
        // source that can start a quote or a list is a level that `nested` compares with `trying`.
        name: "nestingSource",
        level: "block",
        tokenizer(src) {
          const mark = firstMark(src);
          if (mark === QUOTE || isListMark(mark)) nestingOf(this.lexer).trying = src;
          return undefined;
        },
      },
    ],
    tokenizer: {
      blockquote(src) {
        if (firstMark(src) !== QUOTE) return Tokenizer.prototype.blockquote.call(this, src);
        // The blockquote rule matches exactly where this does, and matching it reads the whole quote.
        const starts = this.rules.other.blockquoteStart.test(src);
        return nested(this.lexer, src, starts, () => Tokenizer.prototype.blockquote.call(this, src));
      },
      list(src) {
        if (!isListMark(firstMark(src))) return Tokenizer.prototype.list.call(this, src);
        const starts = this.rules.block.list.test(src);
        return nested(this.lexer, src, starts, () => Tokenizer.prototype.list.call(this, src));
      },
    },
  };
  return { extension, level };
}

const SPACE = 0x20;
const QUOTE = 0x3e;
const LIST_MARKS = new Set([0x2a, 0x2b, 0x2d]);
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;

// The code of the first character after up to three spaces, where a quote's `>` or a list's marker has to be, or
// NaN at the end of the source.
function firstMark(src: string): number {
  let at = 0;
  while (at < 3 && src.charCodeAt(at) === SPACE) at += 1;
  return src.charCodeAt(at);
}

function isListMark(code: number): boolean {
  return LIST_MARKS.has(code) || (code >= DIGIT_0 && code <= DIGIT_9);
}
