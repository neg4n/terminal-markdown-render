import { Tokenizer } from "marked";
import type { MarkedExtension, Tokens } from "marked";

export interface InlineExtension {
  extension: MarkedExtension;
  starts: string;
}

export const MARKED_TEXT_STOPS = "\\<![`*~_\n@";
// marked's text rule looks a few characters ahead, for `://` after `http` and the like, so a run is lexed with that
// many characters after the place it is cut.
const LOOKAHEAD = 8;
const LEADING_RUN = /^(?:`+|~+)/;

export function textRuns(starts: string): MarkedExtension {
  const stop = new RegExp(`[${escapeClass(MARKED_TEXT_STOPS + starts)}]`, "g");
  return {
    tokenizer: {
      inlineText(src) {
        // marked's rule takes a leading run of backticks or tildes whole, so the run is not cut inside it.
        stop.lastIndex = LEADING_RUN.exec(src)?.[0].length ?? 1;
        const cut = stop.exec(src)?.index;
        if (cut === undefined) return wholeRun(this, src);
        const run = runWithLookahead(this, src, cut);
        if (!run || run.raw.length <= cut) return run;
        return runCutAt(this, src, cut);
      },
    },
  };
}

function wholeRun(tokenizer: Tokenizer, src: string): Tokens.Text | undefined {
  return Tokenizer.prototype.inlineText.call(tokenizer, src);
}

function runWithLookahead(tokenizer: Tokenizer, src: string, cut: number): Tokens.Text | undefined {
  return Tokenizer.prototype.inlineText.call(tokenizer, src.slice(0, cut + LOOKAHEAD));
}

function runCutAt(tokenizer: Tokenizer, src: string, cut: number): Tokens.Text | undefined {
  return Tokenizer.prototype.inlineText.call(tokenizer, src.slice(0, cut));
}

function escapeClass(characters: string): string {
  return characters.replace(/[\\\]^-]/g, "\\$&");
}
