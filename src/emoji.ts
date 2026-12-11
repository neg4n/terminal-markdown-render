import type { MarkedExtension } from "marked";

import { lazy } from "./lazy";
import type { InlineExtension } from "./text-runs";

export type Shortcodes = ReadonlyMap<string, string>;

// gemoji is an ES module and this build is CommonJS, so it loads through import(), which tsc keeps as it is.
const shortcodes = lazy<Shortcodes>(async () => {
  const { nameToEmoji } = await import("gemoji");
  return new Map(Object.entries(nameToEmoji));
});

// GitHub's pattern: a name of word characters, `+` or `-` between colons, with no word boundary needed on either side.
const SHORTCODE = /^:([\w+-]+):/;
const ANY_SHORTCODE = /:[\w+-]+:/;

// Loads the shortcodes when the text holds something shaped like one. Until they are loaded no shortcode renders.
export async function loadShortcodesFor(text: string): Promise<void> {
  if (ANY_SHORTCODE.test(text)) await shortcodes.load();
}

// `:tada:` renders as 🎉. A name gemoji does not know stays text. Code spans, raw HTML, links and autolinks are lexed
// by marked's own tokenizers before a colon inside them is reached. While `plain()` is true the renderer writes the
// shortcode itself, which heading slugs are made from.
export function emojiExtension(plain: () => boolean): InlineExtension {
  const extension: MarkedExtension = {
    extensions: [
      {
        name: "emoji",
        level: "inline",
        tokenizer(src) {
          const match = SHORTCODE.exec(src);
          const name = match?.[1];
          if (!match || name === undefined || !shortcodes.loaded()?.has(name)) return undefined;
          return { type: "emoji", raw: match[0] };
        },
        renderer: ({ raw }) => (plain() ? raw : (shortcodes.loaded()?.get(raw.slice(1, -1)) ?? raw)),
      },
    ],
  };
  return { extension, starts: ":" };
}
