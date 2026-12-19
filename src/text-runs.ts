import { Tokenizer } from "marked";
import type { MarkedExtension, Token, TokenizerExtension, Tokens } from "marked";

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
  const autolinks = autolinkStarts();
  return {
    extensions: [autolinks.place],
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
      url(src) {
        return autolinks.mayStart(src) ? false : undefined;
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

// marked's GFM url rule matches `www.`, a scheme or `mailto:`/`xmpp:` ended by `:`, or an email address: a run of
// [A-Za-z0-9._+-] ended by `@`. It tries that rule at every place in a paragraph, and on a long run of such characters
// with no `@` after it, each try reads the rest of the run: `_a` repeated 64,000 times took 18 seconds. marked 18.4.2
// skips those tries itself, but only while its own text tokenizer is in use.
//
// marked offers a tokenizer the suffixes of one text with one tokens array, so a distance from the end of `src`
// names the same place in every call for that array.
type FromEnd = number;

interface LocalRun {
  from: FromEnd;
  end: FromEnd;
}

interface AutolinkStarts {
  place: TokenizerExtension;
  mayStart(src: string): boolean;
}

function autolinkStarts(): AutolinkStarts {
  let placeSrc = "";
  let placeTokens: Token[] | undefined;
  const runs = new WeakMap<Token[], LocalRun>();
  // Matches nothing. marked tries the inline extensions first at each place, and its url tokenizer, when it gets to
  // it, at the same place.
  const extension: TokenizerExtension = {
    name: "autolinkPlace",
    level: "inline",
    tokenizer(src, tokens) {
      placeSrc = src;
      placeTokens = tokens;
      return undefined;
    },
  };
  function localRunEnd(src: string): number {
    if (!isLocal(src.charCodeAt(0))) return 0;
    const here = src.length;
    const tokens = placeSrc === src ? placeTokens : undefined;
    const known = tokens && runs.get(tokens);
    if (known && known.from >= here && here > known.end) return here - known.end;
    let end = 1;
    while (end < here && isLocal(src.charCodeAt(end))) end += 1;
    // A short run is cheaper to read again than to remember.
    if (tokens && end > SHORT_RUN) runs.set(tokens, { from: here, end: here - end });
    return end;
  }
  return {
    place: extension,
    mayStart(src) {
      if (src.startsWith("www.")) return true;
      const end = localRunEnd(src);
      const after = src.charCodeAt(end);
      return end > 0 && (after === AT || after === COLON);
    },
  };
}

const SHORT_RUN = 64;
const AT = 0x40;
const COLON = 0x3a;

function isLocal(code: number): boolean {
  return (
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x30 && code <= 0x39) ||
    code === 0x2e ||
    code === 0x5f ||
    code === 0x2b ||
    code === 0x2d
  );
}
