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
import { createMarkdown, DIAGRAMS, markLines, type Markdown, type Parsed } from "./markdown";
import { loadMath, MATH_TOKENS, mathStyle } from "./math";
import { outlineAround, outlineEntries } from "./outline";
import { BLOCKS, blocksHtml, joinParts, OUTLINE, TAIL, type PageBlock, type PageParts } from "./page-parts";
import { paintDiff } from "./paint";
import { loadHtmlFilter } from "./sanitize";
import type { ColorScheme } from "./scheme";
import { settle } from "./settle";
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

export type Render = (source: string, title: string, colors: PageColors, signal?: AbortSignal) => Promise<string>;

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
  signal?: AbortSignal,
  options?: RenderOptions,
) => Promise<RenderedParts>;

export interface RenderOptions {
  highlightWait?: number;
  diagramWait?: number;
}

export interface RenderedParts extends PageParts {
  later: Promise<boolean>[];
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
  return async (source, title, colors, signal, options) => {
    markdown ??= createMarkdown(budgets.formulas, renders);
    const use = renders.begin();
    let finished = false;
    try {
      const { prelude, blocks, tail, patchable, headings, math, later } = await toHtml(
        markdown,
        { colours, drawings, scheme: colors.scheme, use },
        source,
        signal,
        options ?? {},
      );
      const style = stylesheet(colors) + (math ? await mathStyle() : "");
      const entries = outlineEntries(headings);
      const shell = `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${style}</style></head>
<body>${ICON_SPRITE}<main>${prelude}${BLOCKS}${TAIL}</main>${entries === null ? "" : outlineAround(OUTLINE)}</body></html>`;
      finished = true;
      return { shell, blocks, tail, outline: entries, patchable, later };
    } finally {
      renders.end(use, finished);
    }
  };
}

interface Content {
  prelude: string;
  blocks: PageBlock[];
  tail: PageBlock;
  patchable: boolean;
}

// Runs marked's steps one by one instead of its async `parse`, which passes one entry per token to a single
// Promise.all. V8's Promise.all never settles once that list reaches 2^21 - 1 entries, about 350,000 links.
async function toHtml(
  { markdown, frontmatter, footnotes, parse }: Markdown,
  painters: BlockPainters,
  source: string,
  signal: AbortSignal | undefined,
  { highlightWait, diagramWait }: RenderOptions,
): Promise<
  Pick<Parsed, "headings"> & Content & Pick<RenderedParts, "later"> & { math: boolean }
> {
  const text = source.replace(/\r\n?/g, "\n");
  await loadShortcodesFor(text);
  const { token: front, body } = await frontmatter.split(text);
  const lexed = markdown.lexer(body);
  if (front) lexed.unshift(front);
  const citations = footnotes.citations(lexed);
  const tokens = markLines(lexed);
  const end = tokens.splice(-1);
  const extensionWalk = markdown.defaults.walkTokens;
  const codes: Tokens.Code[] = [];
  let math = false;
  let html = false;
  const visit = (token: Token): void => {
    citations?.cite(token);
    extensionWalk?.(token);
    if (MATH_TOKENS.has(token.type)) math = true;
    else if (isCode(token)) codes.push(token);
    else if (token.type === "html") html = true;
  };
  markdown.walkTokens(tokens, visit);
  const section = citations?.section((content) => {
    markdown.walkTokens(content, visit);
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
  const { highlighting } = await highlightBlocks(codeBlocks, painters, signal, highlightWait);
  signal?.throwIfAborted();
  const drawings = drawDiagrams(diagrams, painters, signal);
  const undrawn = new Set(drawings);
  for (const drawing of drawings) void drawing.then(() => undrawn.delete(drawing));
  const drawn = Promise.all(drawings);
  await (diagramWait === undefined ? drawn : settlesWithin(drawn, diagramWait));
  signal?.throwIfAborted();
  const later = [...(highlighting ? [highlighting] : []), ...undrawn];
  const { prelude, blocks, notes, endLine, balanced, ...parsed } = parse(
    tokens,
    section,
    end,
    section ? footnotes.ids(section) : [],
    painters.use,
  );
  if (balanced) {
    const patchable = prelude === "";
    return { ...parsed, prelude, blocks, tail: { line: endLine, html: notes }, patchable, math, later };
  }
  const settled = (await settle(prelude + blocksHtml(blocks))) + (await settle(notes));
  return {
    ...parsed,
    prelude: "",
    blocks: [],
    tail: { line: endLine, html: settled },
    patchable: false,
    math,
    later,
  };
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
): Promise<boolean>[] {
  let previous: Promise<unknown> = Promise.resolve();
  return tokens.map((token) => {
    const drawing = previous.then(() => !signal?.aborted && drawDiagram(token, painters));
    previous = drawing;
    return drawing;
  });
}

async function drawDiagram(token: Tokens.Code, { drawings, scheme, use }: BlockPainters): Promise<boolean> {
  if (!drawings) return false;
  const { image, cached } = await drawings.draw(token.text, scheme, use);
  if (image !== null) DIAGRAMS.set(token, image);
  return cached;
}

async function highlightBlocks(
  tokens: Tokens.Code[],
  { colours, use }: BlockPainters,
  signal: AbortSignal | undefined,
  wait: number | undefined,
): Promise<{ highlighting: Promise<boolean> | null }> {
  const missed: Tokens.Code[] = [];
  for (const token of tokens) {
    const language = languageOf(token);
    if (!language || PLAIN_LANGUAGES.has(language)) continue;
    if (DIFF_LANGUAGES.has(language)) setPainted(token, paintDiff(token.text));
    else {
      const cached = colours.kept(token.text, use);
      if (cached === undefined) missed.push(token);
      else setPainted(token, cached);
    }
  }
  const asked = colours.paint([...new Set(missed.map(({ text }) => text))], { use, signal });
  const done = wait === undefined ? await asked.done.then(() => true) : await settlesWithin(asked.done, wait);
  for (const token of missed) {
    const painting = asked.painted.get(token.text);
    if (painting !== undefined) setPainted(token, painting);
  }
  return { highlighting: done ? null : asked.done };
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

function setPainted(token: Tokens.Code, html: string): void {
  token.text = html;
  token.escaped = true;
}
