import fs from "node:fs";
import path from "node:path";

import type { MarkedExtension, Token, Tokens } from "marked";

import { escapeHtml } from "./html";
import { lazy } from "./lazy";
import { createLru, textLength, type Renders } from "./lru";
import type { InlineExtension } from "./text-runs";

interface Formula {
  tex: string;
  display: boolean;
}

export const MATH_TOKENS = new Set(["math", "mathBlock"]);

const katex = lazy(async () => (await import("katex")).default);

// Loads KaTeX, for a document whose tokens hold a formula or a math block.
export async function loadMath(): Promise<void> {
  await katex.load();
}

// GitHub's math: `$…$` and `` $`…`$ `` inline, `$$…$$` inline or on lines of its own, rendered by KaTeX. A `$`
// opens only when no whitespace follows it and closes only when no whitespace or backslash comes before it and no
// digit after it, so `$5 and $10` stays text. Code spans and code blocks are lexed by marked before a `$` in them
// is reached. While `plain()` is true a formula renders as written, which heading slugs are made from.
export function mathExtension(plain: () => boolean, renderFormula: FormulaRenderer): InlineExtension {
  const formulas = new WeakMap<Tokens.Generic, Formula>();
  const findInline = searcher();
  const findBlock = searcher();

  function token(type: string, raw: string, formula: Formula): Tokens.Generic {
    const generic: Tokens.Generic = { type, raw };
    formulas.set(generic, formula);
    return generic;
  }

  function render(generic: Tokens.Generic): string {
    const formula = formulas.get(generic);
    if (!formula) return "";
    if (plain()) return generic.raw;
    const html = fitsKatex(formula.tex) ? renderFormula(formula.tex, formula.display) : null;
    if (html === null) {
      const source = escapeHtml(generic.raw);
      return generic.type === "mathBlock" ? `<p>${source.replace(/\n+$/, "")}</p>\n` : source;
    }
    return generic.type === "mathBlock" ? `<div class="math-block">${html}</div>\n` : html;
  }

  const extension: MarkedExtension = {
    extensions: [
      {
        name: "mathBlock",
        level: "block",
        tokenizer(src, tokens) {
          const open = DISPLAY_OPEN.exec(src);
          if (!open) return undefined;
          // From the newline that ends the opening line, so an empty formula closes on the next line.
          const close = findBlock(src, open[0].length - 1, tokens, DISPLAY_CLOSE);
          if (!close) return undefined;
          const tex = src.slice(open[0].length, close.index);
          return token("mathBlock", src.slice(0, close.end), { tex, display: true });
        },
        renderer: render,
      },
      {
        name: "math",
        level: "inline",
        tokenizer(src, tokens) {
          if (src.charCodeAt(0) !== DOLLAR) return undefined;
          const form = INLINE_FORMS.find(({ open }) => open.test(src));
          if (!form) return undefined;
          const from = form.length;
          const close = findInline(src, from, tokens, form.close);
          if (!close || close.index === from) return undefined;
          return token("math", src.slice(0, close.end), { tex: src.slice(from, close.index), display: form.display });
        },
        renderer: render,
      },
    ],
  };
  return { extension, starts: "$" };
}

const DOLLAR = 36;
const DISPLAY_OPEN = /^ {0,3}\$\$[ \t]*\n/;
const DISPLAY_CLOSE = /\n {0,3}\$\$[ \t]*(?:\n|$)/g;

interface InlineForm {
  open: RegExp;
  // The length of the opening delimiter.
  length: number;
  close: RegExp;
  display: boolean;
}

// In order: `$$` would otherwise open a `$` formula with a `$` in it.
const INLINE_FORMS: readonly InlineForm[] = [
  { open: /^\$`/, length: 2, close: /`\$/g, display: false },
  { open: /^\$\$(?!\$)/, length: 2, close: /\$\$/g, display: true },
  { open: /^\$(?![\s$])/, length: 1, close: /(?<![\s\\])\$(?!\d)/g, display: false },
];

interface Found {
  index: number;
  end: number;
}

type Search = (src: string, from: number, tokens: Token[], pattern: RegExp) => Found | undefined;

// A search and its result, each position counted back from the end of the text.
interface Searched {
  from: number;
  found: Found | null;
}

// The first match of a pattern at or after `from`. Every src marked passes along with one tokens array is the rest
// of the same text, so a search remembers its answer by distance from the end: a paragraph of many `$` without a
// closing one is searched once, not once per `$`.
function searcher(): Search {
  const memo = new WeakMap<Token[], Map<RegExp, Searched>>();
  return (src, from, tokens, pattern) => {
    const byPattern = memo.get(tokens) ?? new Map<RegExp, Searched>();
    memo.set(tokens, byPattern);
    const start = src.length - from;
    const known = byPattern.get(pattern);
    // An earlier search from here or before covers this one when it found nothing or found something from here on.
    if (known && known.from >= start && (known.found === null || known.found.index <= start)) {
      return known.found ? { index: src.length - known.found.index, end: src.length - known.found.end } : undefined;
    }
    pattern.lastIndex = from;
    const match = pattern.exec(src);
    const found = match ? { index: match.index, end: match.index + match[0].length } : undefined;
    const fromEnd = found ? { index: src.length - found.index, end: src.length - found.end } : null;
    byPattern.set(pattern, { from: start, found: fromEnd });
    return found;
  };
}

// KaTeX's time grows faster than the formula: 128,000 characters took over 20 seconds. A longer formula shows
// its source instead.
const MAX_TEX_LENGTH = 10_000;

export function fitsKatex(tex: string): boolean {
  return tex.length <= MAX_TEX_LENGTH;
}

// The HTML of a formula, or null when KaTeX threw.
export type FormulaRenderer = (tex: string, display: boolean) => string | null;

// Renders a formula with KaTeX, which gives the same HTML for the same TeX and display mode, so a formula rendered
// lately is not rendered again. The formulas kept, TeX and HTML together, add up to at most `budget` characters,
// besides those `renders` keeps; `use` gives the render a formula is rendered for. KaTeX shows a formula it cannot
// parse as an error, but it can still throw, as a stack overflow does for a few thousand nested square roots; such a
// formula is not kept, since that can depend on the stack it was rendered on.
export function formulaRenderer(budget: number, renders: Renders, use: () => number | undefined): FormulaRenderer {
  const rendered = createLru<string, string>({ budget, measure: textLength, renders });
  return (tex, display) => {
    const key = `${display ? "display" : "inline"}:${tex}`;
    const cached = rendered.get(key, use());
    if (cached !== undefined) return cached;
    const loaded = katex.loaded();
    if (!loaded) throw new Error("KaTeX was used before it was loaded");
    let html: string;
    try {
      html = loaded.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" });
    } catch {
      return null;
    }
    rendered.set(key, html, use());
    return html;
  };
}

let style: Promise<string> | undefined;

// KaTeX's stylesheet with each woff2 font embedded as a data: URL, made once per process. The page's origin is
// opaque and fonts load in CORS mode, so a font from a URL of the app's own scheme is blocked.
export function mathStyle(): Promise<string> {
  style ??= embedFonts();
  return style;
}

async function embedFonts(): Promise<string> {
  const dist = path.dirname(require.resolve("katex"));
  const css = await fs.promises.readFile(path.join(dist, "katex.min.css"), "utf8");
  const fonts = new Map<string, string>();
  for (const [, file] of css.matchAll(FONT_SOURCES)) {
    if (file !== undefined && !fonts.has(file)) {
      fonts.set(file, await fs.promises.readFile(path.join(dist, "fonts", file), "base64"));
    }
  }
  // Only the woff2 source is kept; Electron reads woff2, and each embedded source adds to every page with math.
  return css.replace(FONT_SOURCES, (_sources, file: string) => `src:url(data:font/woff2;base64,${fonts.get(file)}) format("woff2")`);
}

const FONT_SOURCES = /src:url\(fonts\/([\w-]+\.woff2)\) format\("woff2"\)(?:,url\([^)]*\) format\("[\w-]+"\))*/g;
