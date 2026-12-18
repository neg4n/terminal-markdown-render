import fs from "node:fs";
import path from "node:path";

import type { MarkedExtension, RendererThis, Token, Tokens } from "marked";

import { escapeHtml } from "./html";
import { lazy } from "./lazy";
import { createRenderCache, textLength, type Renders } from "./lru";
import { pageOf, type PageWriting } from "./page-writing";
import type { InlineExtension } from "./text-runs";

interface Formula {
  tex: string;
  display: boolean;
}

export const MATH_TOKENS = new Set(["math", "mathBlock"]);

const katex = lazy(async () => (await import("katex")).default);

export async function loadMath(): Promise<void> {
  await katex.load();
}

export function mathExtension(renderFormula: FormulaRenderer): InlineExtension {
  const formulas = new WeakMap<Tokens.Generic, Formula>();
  const findInline = searcher();
  const findBlock = searcher();

  function token(type: string, raw: string, formula: Formula): Tokens.Generic {
    const generic: Tokens.Generic = { type, raw };
    formulas.set(generic, formula);
    return generic;
  }

  function render(this: RendererThis, generic: Tokens.Generic): string {
    const formula = formulas.get(generic);
    if (!formula) return "";
    const page = pageOf(this.parser);
    if (page.writing !== "html") return generic.raw;
    const html = fitsKatex(formula.tex) ? renderFormula(formula.tex, formula.display, page) : null;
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
  length: number;
  close: RegExp;
  display: boolean;
}

const CODE_MATH: InlineForm = { open: /^\$`/, length: 2, close: /`\$/g, display: false };
const DISPLAY_MATH: InlineForm = { open: /^\$\$(?!\$)/, length: 2, close: /\$\$/g, display: true };
const DOLLAR_MATH: InlineForm = { open: /^\$(?![\s$])/, length: 1, close: /(?<![\s\\])\$(?!\d)/g, display: false };

const INLINE_FORMS: readonly InlineForm[] = [CODE_MATH, DISPLAY_MATH, DOLLAR_MATH];

interface Found {
  index: number;
  end: number;
}

type Search = (src: string, from: number, tokens: Token[], pattern: RegExp) => Found | undefined;

// marked offers a tokenizer the suffixes of one text with one tokens array, so a distance from the end of `src`
// names the same place in every call for that array.
type FromEnd = number;

interface Searched {
  searchedFrom: FromEnd;
  found: { index: FromEnd; end: FromEnd } | null;
}

function searcher(): Search {
  const memo = new WeakMap<Token[], Map<RegExp, Searched>>();
  return (src, from, tokens, pattern) => {
    const fromEnd = (offset: number): FromEnd => src.length - offset;
    const offsetOf = (distance: FromEnd): number => src.length - distance;
    const byPattern = memo.get(tokens) ?? new Map<RegExp, Searched>();
    memo.set(tokens, byPattern);
    const start = fromEnd(from);
    const known = byPattern.get(pattern);
    if (known && known.searchedFrom >= start && (known.found === null || known.found.index <= start)) {
      return known.found ? { index: offsetOf(known.found.index), end: offsetOf(known.found.end) } : undefined;
    }
    pattern.lastIndex = from;
    const match = pattern.exec(src);
    const found = match ? { index: match.index, end: match.index + match[0].length } : undefined;
    byPattern.set(pattern, {
      searchedFrom: start,
      found: found ? { index: fromEnd(found.index), end: fromEnd(found.end) } : null,
    });
    return found;
  };
}

// KaTeX's time grows faster than the formula: 128,000 characters took over 20 seconds.
const MAX_TEX_LENGTH = 10_000;

export function fitsKatex(tex: string): boolean {
  return tex.length <= MAX_TEX_LENGTH;
}

// 17 chapters of Dive into Deep Learning and 5 Hugging Face blog posts in one file, 623 KB of Markdown, typeset to 3.6 MB.
// A formula just under MAX_TEX_LENGTH typesets to about 1.5 MB.
const MAX_PAGE_MATH_LENGTH = 8_000_000;

export type FormulaRenderer = (tex: string, display: boolean, page: PageWriting) => string | null;

// KaTeX shows a formula it cannot parse as an error, but it can still throw, as a stack overflow does for a few
// thousand nested square roots; such a formula is not kept, since that can depend on the stack it was rendered on.
export function formulaRenderer(budget: number, renders: Renders): FormulaRenderer {
  const rendered = createRenderCache<string, string>({ budget, measure: textLength, renders });
  const typeset = (tex: string, display: boolean, use: number): string | null => {
    const key = `${display ? "display" : "inline"}:${tex}`;
    const cached = rendered.get(key, use);
    if (cached !== undefined) return cached;
    const loaded = katex.loaded();
    if (!loaded) throw new Error("KaTeX was used before it was loaded");
    let html: string;
    try {
      html = loaded.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" });
    } catch {
      return null;
    }
    rendered.set(key, html, use);
    return html;
  };
  return (tex, display, page) => {
    if (page.typesetMath >= MAX_PAGE_MATH_LENGTH) return null;
    const html = typeset(tex, display, page.use);
    page.typesetMath += html?.length ?? 0;
    return html;
  };
}

// The page's origin is opaque and fonts load in CORS mode, so a font from a URL of the app's own scheme is blocked.
let style: Promise<string> | undefined;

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
  return css.replace(FONT_SOURCES, (_sources, file: string) => `src:url(data:font/woff2;base64,${fonts.get(file)}) format("woff2")`);
}

const FONT_SOURCES = /src:url\(fonts\/([\w-]+\.woff2)\) format\("woff2"\)(?:,url\([^)]*\) format\("[\w-]+"\))*/g;
