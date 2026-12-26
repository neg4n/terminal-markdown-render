// src/katex-files.ts in the engine bundle: KaTeX's stylesheet and fonts built in by scripts/build-native.mjs, the
// stylesheet as text and each font as base64, the same text and base64 the Node module reads from the katex package.
import css from "katex/dist/katex.min.css";
import fonts from "tmdr:katex-fonts";

import type { KatexFiles } from "../katex-files";

export const KATEX_FILES: KatexFiles = {
  css: async () => css,
  async font(file) {
    const font = fonts[file];
    if (font === undefined) throw new Error(`ENOENT: KaTeX has no font ${file}`);
    return font;
  },
};
