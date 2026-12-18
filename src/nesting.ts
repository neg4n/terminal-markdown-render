import { Tokenizer } from "marked";
import type { Lexer, MarkedExtension, Tokens } from "marked";

export const MAX_NESTING = 100;
export const MAX_NESTED_SOURCE = 256_000_000;

export class NestingTooDeep extends Error {
  constructor() {
    super("the document is nested too deeply");
    this.name = "NestingTooDeep";
  }
}

class DepthLimit {
  #depth = 0;

  within<T>(lex: () => T): T {
    this.#depth += 1;
    try {
      if (this.#depth > MAX_NESTING) throw new NestingTooDeep();
      return lex();
    } finally {
      this.#depth -= 1;
    }
  }
}

class SourceBudget {
  #charged = 0;
  readonly #max: number;

  constructor(max: number) {
    this.#max = max;
  }

  charge(length: number): void {
    this.#charged += length;
    if (this.#charged > this.#max) throw new NestingTooDeep();
  }
}

interface Nesting {
  depth: DepthLimit;
  source: SourceBudget;
  offeredByBlockTokens: string | undefined;
}

export interface NestingLimit {
  extension: MarkedExtension;
  level<T>(lexer: Lexer, lex: () => T): T;
  refuseEarly(source: string): void;
}

export function nestingLimit(maxSource = MAX_NESTED_SOURCE): NestingLimit {
  const counts = new WeakMap<Lexer, Nesting>();
  function nestingOf(lexer: Lexer): Nesting {
    const nesting = counts.get(lexer) ?? {
      depth: new DepthLimit(),
      source: new SourceBudget(maxSource),
      offeredByBlockTokens: undefined,
    };
    counts.set(lexer, nesting);
    return nesting;
  }
  function level<T>(lexer: Lexer, lex: () => T): T {
    return nestingOf(lexer).depth.within(lex);
  }
  function nested<T extends Tokens.Blockquote | Tokens.List>(
    lexer: Lexer,
    src: string,
    starts: boolean,
    lex: () => T | undefined,
  ): T | undefined {
    if (!starts) return lex();
    const nesting = nestingOf(lexer);
    // marked's blockquote tokenizer hands a lazy continuation line, with the rest of the quote, to the list or
    // blockquote tokenizer itself instead of through blockTokens: once per such line.
    if (nesting.offeredByBlockTokens !== src) nesting.source.charge(src.length);
    return nesting.depth.within(() => {
      const token = lex();
      if (token) nesting.source.charge(token.raw.length);
      return token;
    });
  }
  const extension: MarkedExtension = {
    extensions: [
      {
        // Matches nothing. marked tries the block extensions first at each place blockTokens reads from.
        name: "nestingSource",
        level: "block",
        tokenizer(src) {
          const mark = firstMark(src);
          if (mark === QUOTE || isListMark(mark)) nestingOf(this.lexer).offeredByBlockTokens = src;
          return undefined;
        },
      },
    ],
    tokenizer: {
      blockquote(src) {
        if (firstMark(src) !== QUOTE) return Tokenizer.prototype.blockquote.call(this, src);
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
  return { extension, level, refuseEarly: (source) => refuseEarly(source, maxSource) };
}

// Reads the quote and list markers at the start of each line to find a lower bound on the depth, and on the characters
// the nested blocks will be charged, before marked copies and lexes each level again. It stops at the first line that
// is not a blank line, a paragraph line or a quote or list item holding one: that line can open a code block, HTML
// block, formula or link title whose lines look nested but are not.
function refuseEarly(source: string, maxSource: number): void {
  const items: number[] = [];
  let charged = 0;
  for (let start = 0; start < source.length; ) {
    const newline = source.indexOf("\n", start);
    const end = newline === -1 ? source.length : newline;
    const line = source.slice(start, end).trimEnd();
    start = end + 1;
    if (line === "") {
      items.length = 0;
      continue;
    }
    const prefix = PLAIN_LINE.exec(line);
    if (!prefix) return;
    const [, indent = "", first = "", rest = ""] = prefix;
    const column = indent.length;
    while ((items.at(-1) ?? 0) > column) items.pop();
    if (column - (items.at(-1) ?? 0) > 3) {
      items.length = 0;
      continue;
    }
    const markers = first === "" ? [] : [column, ...markerColumns(rest, column + first.length)];
    const depth = items.length + markers.length;
    if (depth > MAX_NESTING) throw new NestingTooDeep();
    charged += items.length * (line.length - column);
    for (const at of markers) charged += line.length - at;
    if (charged > maxSource) throw new NestingTooDeep();
    if (markers.length === 1 && first !== ">" && first !== "> ") items.push(column + first.length);
    else if (markers.length > 1) items.length = 0;
  }
}

// A line that starts a list with a digit can go on a paragraph instead, so only a later marker on the line may be one.
const PLAIN_LINE = /^( *)(?:(> ?|[-*+] )((?: {0,3}(?:> ?|[-*+] |\d{1,9}[.)] ))*))?[A-Za-z0-9]/;
const LATER_MARKER = / {0,3}(?:> ?|[-*+] |\d{1,9}[.)] )/y;

function markerColumns(markers: string, from: number): number[] {
  const columns: number[] = [];
  LATER_MARKER.lastIndex = 0;
  for (let match = LATER_MARKER.exec(markers); match; match = LATER_MARKER.exec(markers)) {
    const spaces = match[0].length - match[0].trimStart().length;
    columns.push(from + match.index + spaces);
  }
  return columns;
}

const SPACE = 0x20;
const QUOTE = 0x3e;
const LIST_MARKS = new Set([0x2a, 0x2b, 0x2d]);
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;

function firstMark(src: string): number {
  let at = 0;
  while (at < 3 && src.charCodeAt(at) === SPACE) at += 1;
  return src.charCodeAt(at);
}

function isListMark(code: number): boolean {
  return LIST_MARKS.has(code) || (code >= DIGIT_0 && code <= DIGIT_9);
}
