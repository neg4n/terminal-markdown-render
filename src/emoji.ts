import type { MarkedExtension } from "marked";

import type { InlineExtension } from "./text-runs";

export type Shortcodes = ReadonlyMap<string, string>;

// gemoji is an ES module and this build is CommonJS, so it loads through import(), which tsc keeps as it is.
export async function loadShortcodes(): Promise<Shortcodes> {
  const { nameToEmoji } = await import("gemoji");
  return new Map(Object.entries(nameToEmoji));
}

// GitHub's pattern: a name of word characters, `+` or `-` between colons, with no word boundary needed on either side.
const SHORTCODE = /^:([\w+-]+):/;

// `:tada:` renders as 🎉. A name gemoji does not know stays text. Code spans, raw HTML, links and autolinks are lexed
// by marked's own tokenizers before a colon inside them is reached. While `plain()` is true the renderer writes the
// shortcode itself, which heading slugs are made from.
export function emojiExtension(shortcodes: Shortcodes, plain: () => boolean): InlineExtension {
  const extension: MarkedExtension = {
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
  };
  return { extension, starts: ":" };
}
