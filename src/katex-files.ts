import fs from "node:fs";
import path from "node:path";

// KaTeX's stylesheet and the fonts it names, read from the katex package. The engine bundle (scripts/build-native.mjs)
// puts src/engine/katex-files.ts in this module's place, which has both built in.
export interface KatexFiles {
  css(): Promise<string>;
  // The font file named in the stylesheet, such as KaTeX_Main-Regular.woff2, in base64.
  font(file: string): Promise<string>;
}

export const KATEX_FILES: KatexFiles = {
  css: () => fs.promises.readFile(path.join(katexDist(), "katex.min.css"), "utf8"),
  font: (file) => fs.promises.readFile(path.join(katexDist(), "fonts", file), "base64"),
};

function katexDist(): string {
  return path.dirname(require.resolve("katex"));
}
