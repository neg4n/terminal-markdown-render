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
    const prefix = plainLine(line);
    if (!prefix) return;
    const { column, markers, opensItem } = prefix;
    while ((items.at(-1) ?? 0) > column) items.pop();
    if (column - (items.at(-1) ?? 0) > 3) {
      items.length = 0;
      continue;
    }
    const depth = items.length + markers.length;
    if (depth > MAX_NESTING) throw new NestingTooDeep();
    charged += items.length * (line.length - column);
    for (const at of markers) charged += line.length - at;
    if (charged > maxSource) throw new NestingTooDeep();
    if (markers.length === 1 && opensItem) items.push(column + 2);
    else if (markers.length > 1) items.length = 0;
  }
}

interface LinePrefix {
  column: number;
  markers: number[];
  opensItem: boolean;
}

// A blank line or paragraph line, after any quote and list markers: the markers' columns, or undefined for another
// line. A line that starts a list with a digit can go on a paragraph instead, so only a later marker on the line may be
// one. The text must start with a letter or digit. A digit can also start an ordered list marker; the text then starts
// at the last place after a marker where a letter or digit stands.
function plainLine(line: string): LinePrefix | undefined {
  let column = 0;
  while (line.charCodeAt(column) === SPACE) column += 1;
  const code = line.charCodeAt(column);
  let at = column;
  if (code === QUOTE) at = column + (line.charCodeAt(column + 1) === SPACE ? 2 : 1);
  else if (LIST_MARKS.has(code) && line.charCodeAt(column + 1) === SPACE) at = column + 2;
  if (at === column) return isAlphanumeric(line.charCodeAt(column)) ? { column, markers: [], opensItem: false } : undefined;
  const chain = [column];
  let text = isAlphanumeric(line.charCodeAt(at)) ? 1 : 0;
  for (let marker = laterMarker(line, at); marker; marker = laterMarker(line, at)) {
    chain.push(marker.column);
    at = marker.end;
    if (isAlphanumeric(line.charCodeAt(at))) text = chain.length;
  }
  if (text === 0) return undefined;
  return { column, markers: chain.slice(0, text), opensItem: code !== QUOTE };
}

// A quote or list marker after up to three spaces, read in one pass: a space after a quote marker always goes with it.
function laterMarker(line: string, from: number): { column: number; end: number } | undefined {
  let column = from;
  while (column < from + 3 && line.charCodeAt(column) === SPACE) column += 1;
  const code = line.charCodeAt(column);
  if (code === QUOTE) return { column, end: column + (line.charCodeAt(column + 1) === SPACE ? 2 : 1) };
  const spaced = (end: number) => (line.charCodeAt(end) === SPACE ? { column, end: end + 1 } : undefined);
  if (LIST_MARKS.has(code)) return spaced(column + 1);
  let digits = column;
  while (digits < column + 9 && isDigit(line.charCodeAt(digits))) digits += 1;
  if (digits === column) return undefined;
  const close = line.charCodeAt(digits);
  return close === DOT || close === PAREN ? spaced(digits + 1) : undefined;
}

const SPACE = 0x20;
const QUOTE = 0x3e;
const LIST_MARKS = new Set([0x2a, 0x2b, 0x2d]);
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;
const DOT = 0x2e;
const PAREN = 0x29;

function firstMark(src: string): number {
  let at = 0;
  while (at < 3 && src.charCodeAt(at) === SPACE) at += 1;
  return src.charCodeAt(at);
}

function isListMark(code: number): boolean {
  return LIST_MARKS.has(code) || isDigit(code);
}

function isDigit(code: number): boolean {
  return code >= DIGIT_0 && code <= DIGIT_9;
}

function isAlphanumeric(code: number): boolean {
  const lower = code | 0x20;
  return isDigit(code) || (lower >= 0x61 && lower <= 0x7a);
}
