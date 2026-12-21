import type { MarkedExtension, Token, Tokens } from "marked";

// marked looks for the closer of each `*` or `_` opener in the rest of the text, and nests each emphasis it finds
// one call deeper: 8,000 times `*a_` took 8 seconds, and 1,500 strong spans inside each other overflow the stack.
// A text with more delimiter characters than this, from its first one on, keeps them as written.
export const MAX_DELIMITERS = 500;

const ASTERISK = 0x2a;
const UNDERSCORE = 0x5f;

// marked offers an inline extension each place of a text before its own rules, with one tokens array per text, and
// never a place inside a code span, link destination, raw HTML or escape. The first place that starts with a delimiter
// has every delimiter marked could pair after it, and the count also takes those inside later code spans and links.
const crowded = new WeakMap<Token[], boolean>();

export const emphasisLimit: MarkedExtension = {
  extensions: [
    {
      name: "emphasisLimit",
      level: "inline",
      tokenizer(src, tokens): Tokens.Text | undefined {
        const delimiter = src.charCodeAt(0);
        if (delimiter !== ASTERISK && delimiter !== UNDERSCORE) return undefined;
        let tooMany = crowded.get(tokens);
        if (tooMany === undefined) {
          tooMany = tooManyDelimiters(src);
          crowded.set(tokens, tooMany);
        }
        if (!tooMany) return undefined;
        let end = 1;
        while (src.charCodeAt(end) === delimiter) end += 1;
        const raw = src.slice(0, end);
        // As marked writes a delimiter run it cannot close.
        return { type: "text", raw, text: raw, escaped: this.lexer.state.inRawBlock };
      },
    },
  ],
};

function tooManyDelimiters(text: string): boolean {
  let count = 0;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if ((code === ASTERISK || code === UNDERSCORE) && ++count > MAX_DELIMITERS) return true;
  }
  return false;
}
