import type { MarkedExtension } from "marked";

import { lazy } from "./lazy";
import type { InlineExtension } from "./text-runs";

export type Shortcodes = ReadonlyMap<string, string>;

const shortcodes = lazy<Shortcodes>(async () => {
  const { nameToEmoji } = await import("gemoji");
  return new Map(Object.entries(nameToEmoji));
});

const SHORTCODE = /^:([\w+-]+):/;
const ANY_SHORTCODE = /:[\w+-]+:/;

export async function loadShortcodesFor(text: string): Promise<void> {
  if (ANY_SHORTCODE.test(text)) await shortcodes.load();
}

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
