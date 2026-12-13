import type { Token, Tokens } from "marked";

import { CodeColours, type Highlight, type HighlightInput } from "./code-colours";
import {
  DIFF_LANGUAGES,
  infoString,
  isCode,
  isMathBlock,
  languageOf,
  MERMAID_LANGUAGE,
  PLAIN_LANGUAGES,
} from "./code-fences";
import { Drawings, type Diagram } from "./drawings";
import { loadShortcodesFor } from "./emoji";
import { escapeHtml } from "./html";
import { ICON_SPRITE } from "./icons";
import { createRenderCache, Renders, textLength } from "./lru";
import { createMarkdown, type Markdown, type Written } from "./markdown";
import { loadMath, MATH_TOKENS, mathStyle } from "./math";
import { outlineAround, outlineEntries } from "./outline";
import { BLOCKS, blocksHtml, joinParts, OUTLINE, TAIL, type PageBlock, type PageParts } from "./page-parts";
import { PageWriting } from "./page-writing";
import { paintDiff } from "./paint";
import { loadHtmlFilter } from "./sanitize";
import type { ColorScheme } from "./scheme";
import { settle } from "./settle";
import { sourceBlocks } from "./source-blocks";
import { stylesheet } from "./stylesheet";

export interface PageColors {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  hairline: string;
  field: string;
  red: string;
  green: string;
  yellow: string;
  magenta: string;
  cyan: string;
  scheme: ColorScheme;
}

export interface Waits {
  highlightMs: number;
  diagramMs: number;
}

export interface RenderOptions {
  signal?: AbortSignal;
  waits?: Waits;
}

export interface Late {
  cached: boolean;
}

export type Render = (source: string, title: string, colors: PageColors, options?: RenderOptions) => Promise<string>;

export interface RendererOptions {
  highlight: Highlight;
  diagram?: Diagram;
  budgets?: CacheBudgets;
}

export interface CacheBudgets {
  painted: number;
  formulas: number;
  images: number;
}

const DEFAULT_BUDGETS: CacheBudgets = { painted: 8_000_000, formulas: 4_000_000, images: 8_000_000 };

export type RenderParts = (
  source: string,
  title: string,
  colors: PageColors,
  options?: RenderOptions,
) => Promise<RenderedParts>;

export type RenderedParts = PageParts & {
  later: Promise<Late>[];
};

export interface PreparedCode {
  painted: ReadonlyMap<Tokens.Code, string>;
  images: ReadonlyMap<Tokens.Code, string>;
}

export function createRenderer(options: RendererOptions): Render {
  const render = createPageRenderer(options);
  return async (...args) => joinParts(await render(...args));
}

export function createPageRenderer({ highlight, diagram, budgets = DEFAULT_BUDGETS }: RendererOptions): RenderParts {
  let markdown: Markdown | undefined;
  const renders = new Renders();
  const painted = createRenderCache<HighlightInput, string>({ budget: budgets.painted, measure: textLength, renders });
  const images = createRenderCache<string, string>({ budget: budgets.images, measure: textLength, renders });
  const colours = new CodeColours(highlight, painted);
  const drawings = diagram === undefined ? undefined : new Drawings(diagram, images);
  return async (source, title, colors, { signal, waits = { highlightMs: Infinity, diagramMs: Infinity } } = {}) => {
    markdown ??= createMarkdown(budgets.formulas, renders);
    const use = renders.begin();
    let finished = false;
    try {
      const { content, headings, math, later } = await toHtml(
        markdown,
        { colours, drawings, scheme: colors.scheme, use },
        source,
        signal,
        waits,
      );
      const style = stylesheet(colors) + (math ? await mathStyle() : "");
      const entries = outlineEntries(headings);
      const shell = pageShell(title, style, entries !== null);
      finished = true;
      return { ...content, shell, outline: entries, later };
    } finally {
      renders.end(use, finished);
    }
  };
}

function pageShell(title: string, style: string, hasOutline: boolean): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${style}</style></head>
<body>${ICON_SPRITE}<main>${BLOCKS}${TAIL}</main>${hasOutline ? outlineAround(OUTLINE) : ""}</body></html>`;
}

type Content =
  | { kind: "patchable"; blocks: PageBlock[]; tail: PageBlock }
  | { kind: "whole"; html: string; endLine: number };

// Runs marked's steps one by one instead of its async `parse`, which passes one entry per token to a single
// Promise.all. V8's Promise.all never settles once that list reaches 2^21 - 1 entries, about 350,000 links.
async function toHtml(
  markdown: Markdown,
  painters: BlockPainters,
  source: string,
  signal: AbortSignal | undefined,
  { highlightMs, diagramMs }: Waits,
): Promise<{ content: Content; headings: Written["headings"]; math: boolean; later: RenderedParts["later"] }> {
  const text = source.replace(/\r\n?/g, "\n");
  await loadShortcodesFor(text);
  const { token: front, body } = await markdown.frontmatter.split(text);
  const tokens = markdown.lex(body);
  if (front) tokens.unshift(front);
  const citations = markdown.footnotes.citations(tokens);
  const codes: Tokens.Code[] = [];
  let math = false;
  let html = false;
  const visit = (token: Token): void => {
    citations?.cite(token);
    if (MATH_TOKENS.has(token.type)) math = true;
    else if (isCode(token)) codes.push(token);
    else if (token.type === "html") html = true;
  };
  markdown.walk(tokens, visit);
  const section = citations?.section((content) => {
    markdown.walk(content, visit);
  });
  if (html || codes.some((code) => infoString(code).includes("&"))) await loadHtmlFilter();
  const codeBlocks: Tokens.Code[] = [];
  const diagrams: Tokens.Code[] = [];
  for (const code of codes) {
    if (isMathBlock(code)) math = true;
    else if (languageOf(code) === MERMAID_LANGUAGE) diagrams.push(code);
    else codeBlocks.push(code);
  }
  if (math) await loadMath();
  signal?.throwIfAborted();
  const { painted, highlighting } = await highlightBlocks(codeBlocks, painters, signal, highlightMs);
  signal?.throwIfAborted();
  const { images, drawings } = drawDiagrams(diagrams, painters, signal);
  const undrawn = new Set(drawings);
  for (const drawing of drawings) void drawing.then(() => undrawn.delete(drawing));
  const drawn = Promise.all(drawings);
  await (diagramMs === Infinity ? drawn : settlesWithin(drawn, diagramMs));
  signal?.throwIfAborted();
  const later = [...(highlighting ? [highlighting] : []), ...undrawn];
  const page = new PageWriting({ use: painters.use, code: { painted, images }, citations });
  const { blocks: sources, endLine } = sourceBlocks(tokens);
  const { blocks, notes, balanced, headings } = markdown.write(sources, section, page);
  if (balanced) {
    return { content: { kind: "patchable", blocks, tail: { line: endLine, html: notes } }, headings, math, later };
  }
  const settled = await settledWithNotesApart(blocksHtml(blocks), notes);
  return { content: { kind: "whole", html: settled, endLine }, headings, math, later };
}

async function settledWithNotesApart(body: string, notes: string): Promise<string> {
  return (await settle(body)) + (await settle(notes));
}

interface BlockPainters {
  colours: CodeColours;
  drawings: Drawings | undefined;
  scheme: ColorScheme;
  use: number;
}

function drawDiagrams(
  tokens: Tokens.Code[],
  painters: BlockPainters,
  signal: AbortSignal | undefined,
): { images: PreparedCode["images"]; drawings: Promise<Late>[] } {
  const images = new Map<Tokens.Code, string>();
  let previous: Promise<unknown> = Promise.resolve();
  const drawings = tokens.map((token) => {
    const drawing = previous.then(() =>
      signal?.aborted ? { cached: false } : drawDiagram(token, images, painters),
    );
    previous = drawing;
    return drawing;
  });
  return { images, drawings };
}

async function drawDiagram(
  token: Tokens.Code,
  images: Map<Tokens.Code, string>,
  { drawings, scheme, use }: BlockPainters,
): Promise<Late> {
  if (!drawings) return { cached: false };
  const { image, late } = await drawings.draw(token.text, scheme, use);
  if (image !== null) images.set(token, image);
  return late;
}

async function highlightBlocks(
  tokens: Tokens.Code[],
  { colours, use }: BlockPainters,
  signal: AbortSignal | undefined,
  wait: number,
): Promise<{ painted: PreparedCode["painted"]; highlighting: Promise<Late> | null }> {
  const painted = new Map<Tokens.Code, string>();
  const missed: Tokens.Code[] = [];
  for (const token of tokens) {
    const language = languageOf(token);
    if (!language || PLAIN_LANGUAGES.has(language)) continue;
    if (DIFF_LANGUAGES.has(language)) painted.set(token, paintDiff(token.text));
    else {
      const cached = colours.kept(token.text, use);
      if (cached === undefined) missed.push(token);
      else painted.set(token, cached);
    }
  }
  const asked = colours.paint([...new Set(missed.map(({ text }) => text))], { use, signal });
  const done = wait === Infinity ? await asked.done.then(() => true) : await settlesWithin(asked.done, wait);
  for (const token of missed) {
    const painting = asked.painted.get(token.text);
    if (painting !== undefined) painted.set(token, painting);
  }
  return { painted, highlighting: done ? null : asked.done };
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const settled = await Promise.race([promise.then(() => true), late]);
  clearTimeout(timer);
  return settled;
}
