import { Tokenizer } from "marked";
import type { MarkedExtension } from "marked";

export interface InlineExtension {
  extension: MarkedExtension;
  // The characters an inline token of the extension can start with.
  starts: string;
}

// Where marked's text rule can stop: its own stop characters, a line end (hard breaks) and `@` (email autolinks).
const RULE_STOPS = "\\\\<!\\[`*~_\\n@";
// marked's text rule looks a few characters ahead, for `://` after `http` and the like, so a run is lexed with that
// many characters after the place it is cut.
const LOOKAHEAD = 8;
const LEADING_RUN = /^(?:`+|~+)/;

// A run of plain text ends before the next character an extension's token can start with, so the extension's
// tokenizer sees it. This takes the place of `start` functions, which marked calls with the whole rest of the
// paragraph at every token, which made a long paragraph of short tokens take quadratic time.
//
// marked's text rule runs to the end of the text when nothing stops it, so it is given the text only up to the next
// place where it or an extension could stop. A run that goes past that place is cut there: at an extension's
// character so the extension sees it, and at a line end or `@`, where the rule does not stop, so the next run starts
// there with all the text after it in view, as marked's own run would continue. Each run is then lexed
// from a search that ends where the run ends, and the whole paragraph is searched about once. marked keeps one
// override of a tokenizer, so every extension that needs this goes through here.
export function textRuns(starts: string): MarkedExtension {
  const stop = new RegExp(`[${RULE_STOPS}${escapeClass(starts)}]`, "g");
  return {
    tokenizer: {
      inlineText(src) {
        // marked's rule takes a leading run of backticks or tildes whole, so the run is not cut inside it.
        stop.lastIndex = LEADING_RUN.exec(src)?.[0].length ?? 1;
        const at = stop.exec(src)?.index;
        if (at === undefined) return Tokenizer.prototype.inlineText.call(this, src);
        const token = Tokenizer.prototype.inlineText.call(this, src.slice(0, at + LOOKAHEAD));
        if (!token || token.raw.length <= at) return token;
        return Tokenizer.prototype.inlineText.call(this, src.slice(0, at));
      },
    },
  };
}

function escapeClass(characters: string): string {
  return characters.replace(/[\\\]^-]/g, "\\$&");
}
