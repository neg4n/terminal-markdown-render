import { Tokenizer } from "marked";
import type { MarkedExtension } from "marked";

export interface InlineExtension {
  extension: MarkedExtension;
  starts: string;
}

const RULE_STOPS = "\\\\<!\\[`*~_\\n@";
// marked's text rule looks a few characters ahead, for `://` after `http` and the like, so a run is lexed with that
// many characters after the place it is cut.
const LOOKAHEAD = 8;
const LEADING_RUN = /^(?:`+|~+)/;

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
