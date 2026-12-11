import { Tokenizer } from "marked";
import type { MarkedExtension } from "marked";

export type Shortcodes = ReadonlyMap<string, string>;

// gemoji is an ES module and this build is CommonJS, so it loads through import(), which tsc keeps as it is.
export async function loadShortcodes(): Promise<Shortcodes> {
  const { nameToEmoji } = await import("gemoji");
  return new Map(Object.entries(nameToEmoji));
}

// GitHub's pattern: a name of word characters, `+` or `-` between colons, with no word boundary needed on either side.
const SHORTCODE = /^:([\w+-]+):/;
const SHORTCODES = /:([\w+-]+):/g;

// `:tada:` renders as 🎉. A name gemoji does not know stays text. Code spans, raw HTML, links and autolinks are lexed
// by marked's own tokenizers before a colon inside them is reached. While `plain()` is true the renderer writes the
// shortcode itself, which heading slugs are made from.
export function emojiExtension(shortcodes: Shortcodes, plain: () => boolean): MarkedExtension {
  return {
    extensions: [
      {
        name: "emoji",
        level: "inline",
        tokenizer(src) {
          const match = SHORTCODE.exec(src);
          const name = match?.[1];
          if (!match || name === undefined || !shortcodes.has(name)) return undefined;
          return { type: "emoji", raw: match[0] };
        },
        renderer: ({ raw }) => (plain() ? raw : (shortcodes.get(raw.slice(1, -1)) ?? raw)),
      },
    ],
    // A run of plain text ends before the next known shortcode, so the tokenizer above sees it. This takes the place
    // of a `start` function, which marked calls with the whole rest of the paragraph at every token: searching that
    // for a shortcode each time made a long paragraph of short tokens take quadratic time.
    tokenizer: {
      inlineText(src) {
        const token = Tokenizer.prototype.inlineText.call(this, src);
        const cut = token && nextShortcode(token.raw, shortcodes);
        return cut ? Tokenizer.prototype.inlineText.call(this, src.slice(0, cut)) : token;
      },
    },
  };
}

// Where the first known shortcode after the start of `text` begins. One at the start would have been taken by the
// emoji tokenizer already, so it is an unknown name.
function nextShortcode(text: string, shortcodes: Shortcodes): number | undefined {
  SHORTCODES.lastIndex = 1;
  for (let match = SHORTCODES.exec(text); match; match = SHORTCODES.exec(text)) {
    const name = match[1];
    if (name !== undefined && shortcodes.has(name)) return match.index;
    // The closing colon of an unknown name can open the next one.
    SHORTCODES.lastIndex = match.index + 1;
  }
  return undefined;
}
