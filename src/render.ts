import { Marked, Parser, Renderer, TextRenderer } from "marked";
import type { MarkedExtension, MarkedOptions, Token, Tokens } from "marked";

import { alertOptions } from "./alerts";
import { copyHref } from "./copy";
import { diagramImage } from "./diagram-image";
import { emojiExtension, loadShortcodesFor } from "./emoji";
import { footnotes, type Footnotes } from "./footnotes";
import { frontmatter, type Frontmatter } from "./frontmatter";
import { escapeHtml } from "./html";
import { createLru, Renders, textLength, type Lru } from "./lru";
import { markedGitHubAlerts } from "./marked-github-markdown-alerts";
import { fitsKatex, formulaRenderer, loadMath, MATH_TOKENS, mathExtension, mathStyle } from "./math";
import { ICON_SPRITE, iconUse } from "./icons";
import { nestingLimit } from "./nesting";
import { outlineAround, outlineEntries, type OutlineHeading } from "./outline";
import { BLOCKS, blocksHtml, joinParts, markerHtml, OUTLINE, TAIL, type PageBlock, type PageParts } from "./page-parts";
import { RawElements } from "./raw-elements";
import { decodeInfoString, filterHtml, loadHtmlFilter } from "./sanitize";
import type { ColorScheme } from "./scheme";
import { settle } from "./settle";
import { textRuns } from "./text-runs";
import { inPageHref, isBareFtpLink, isDroppedUrl } from "./urls";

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

export interface Span {
  type: string;
  start: number;
  end: number;
}

export type Highlight = (codes: readonly string[], signal?: AbortSignal) => Promise<readonly (readonly Span[])[]>;

export type Render = (source: string, title: string, colors: PageColors, signal?: AbortSignal) => Promise<string>;

export type Diagram = (code: string, scheme: ColorScheme) => Promise<string | null>;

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

const PLAIN_LANGUAGES = new Set(["text", "txt", "plain", "plaintext"]);
const DIFF_LANGUAGES = new Set(["diff", "patch"]);
const MATH_LANGUAGE = "math";
const MERMAID_LANGUAGE = "mermaid";

const FENCE_WITH_LANGUAGE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*([^\s`]+)/gm;

export function likelyNeeds(source: string): { highlight: boolean; diagram: boolean } {
  let highlight = false;
  let diagram = false;
  for (const [, word = ""] of source.matchAll(FENCE_WITH_LANGUAGE)) {
    const language = word.toLowerCase();
    if (language === MERMAID_LANGUAGE) diagram = true;
    else if (language !== MATH_LANGUAGE && !PLAIN_LANGUAGES.has(language) && !DIFF_LANGUAGES.has(language)) {
      highlight = true;
    }
    if (highlight && diagram) break;
  }
  return { highlight, diagram };
}

const BODY_FONT = `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`;
const MONO_FONT = `ui-monospace, SFMono-Regular, Menlo, monospace`;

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
  const painted = createLru<string, string>({ budget: budgets.painted, measure: textLength, renders });
  const images = createLru<string, string>({ budget: budgets.images, measure: textLength, renders });
  const inFlight = new Map<string, Promise<Highlighting>>();
  const drawing = new Map<string, Promise<Drawn>>();
  return async (source, title, colors, signal, options) => {
    markdown ??= markdownFor(budgets.formulas, renders);
    const use = renders.begin();
    let finished = false;
    try {
      const draw = diagram && ((code: string) => drawImage(code, colors.scheme, { diagram, images, drawing }, use));
      const { prelude, blocks, tail, patchable, headings, math, later } = await toHtml(
        markdown,
        { highlight, painted, inFlight, draw, use },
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
  { draw, ...painters }: BlockPainters,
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
  const drawings = drawDiagrams(diagrams, draw, signal);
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
  highlight: Highlight;
  painted: Lru<string, string>;
  inFlight: Map<string, Promise<Highlighting>>;
  draw: ((code: string) => Promise<Drawn>) | undefined;
  use: number;
}

const DIAGRAMS = new WeakMap<Tokens.Code, string>();

function drawDiagrams(
  tokens: Tokens.Code[],
  draw: BlockPainters["draw"],
  signal: AbortSignal | undefined,
): Promise<boolean>[] {
  let previous: Promise<unknown> = Promise.resolve();
  return tokens.map((token) => {
    const drawing = previous.then(() => !signal?.aborted && drawDiagram(token, draw));
    previous = drawing;
    return drawing;
  });
}

async function drawDiagram(token: Tokens.Code, draw: BlockPainters["draw"]): Promise<boolean> {
  if (!draw) return false;
  try {
    const { image, cached } = await draw(token.text);
    if (image !== null) DIAGRAMS.set(token, image);
    return cached;
  } catch {
    return false;
  }
}

interface Drawn {
  image: string | null;
  cached: boolean;
}

interface Drawing {
  diagram: Diagram;
  images: Lru<string, string>;
  drawing: Map<string, Promise<Drawn>>;
}

async function drawImage(
  code: string,
  scheme: ColorScheme,
  { diagram, images, drawing }: Drawing,
  use: number,
): Promise<Drawn> {
  const key = `${scheme}:${code}`;
  const cached = images.get(key, use);
  if (cached !== undefined) return { image: cached, cached: false };
  let pending = drawing.get(key);
  if (!pending) {
    const drawn = (async (): Promise<Drawn> => {
      const svg = await diagram(code, scheme);
      const image = svg === null ? null : diagramImage(svg);
      if (image !== null) images.set(key, image, use);
      return { image, cached: image !== null };
    })();
    const forget = (): void => {
      if (drawing.get(key) === drawn) drawing.delete(key);
    };
    drawn.then(forget, forget);
    drawing.set(key, drawn);
    pending = drawn;
  }
  const drawn = await pending;
  if (drawn.image !== null) images.get(key, use);
  return drawn;
}

const FENCE_INFO = /^ {0,3}(?:`{3,}|~{3,})(.*)/;

// marked's `lang` has its backslash escapes removed already, which turns the literal `&` of `\&` into one that starts
// a character reference.
function infoString(token: Tokens.Code): string {
  const fence = FENCE_INFO.exec(token.raw);
  return fence ? (fence[1] ?? "").trim() : (token.lang ?? "");
}

function infoWord(token: Tokens.Code): string | undefined {
  return decodeInfoString(infoString(token)).match(/^\S+/)?.[0];
}

function languageOf(token: Tokens.Code): string | undefined {
  return infoWord(token)?.toLowerCase();
}

function isMathBlock(token: Token): boolean {
  return isCode(token) && languageOf(token) === MATH_LANGUAGE && fitsKatex(token.text);
}

type Highlighting = { kind: "painted"; html: string; cached: boolean } | { kind: "failed" } | { kind: "unsent" };

async function highlightBlocks(
  tokens: Tokens.Code[],
  painters: Omit<BlockPainters, "draw">,
  signal: AbortSignal | undefined,
  wait: number | undefined,
): Promise<{ highlighting: Promise<boolean> | null }> {
  const { painted, use } = painters;
  const missed: Tokens.Code[] = [];
  for (const token of tokens) {
    const language = languageOf(token);
    if (!language || PLAIN_LANGUAGES.has(language)) continue;
    if (DIFF_LANGUAGES.has(language)) setPainted(token, paintDiff(token.text));
    else {
      const cached = painted.get(token.text, use);
      if (cached === undefined) missed.push(token);
      else setPainted(token, cached);
    }
  }
  const html = new Map<string, string>();
  const highlighting = highlightCodes([...new Set(missed.map(({ text }) => text))], painters, signal, html);
  const done = wait === undefined ? await highlighting.then(() => true) : await settlesWithin(highlighting, wait);
  for (const token of missed) {
    const painting = html.get(token.text);
    if (painting !== undefined) setPainted(token, painting);
  }
  return { highlighting: done ? null : highlighting };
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

async function highlightCodes(
  codes: string[],
  { highlight, painted, inFlight, use }: Omit<BlockPainters, "draw">,
  signal: AbortSignal | undefined,
  html: Map<string, string>,
): Promise<boolean> {
  let cached = false;
  let wanted = codes;
  while (wanted.length > 0 && !signal?.aborted) {
    const waits = new Map<string, Promise<Highlighting>>();
    const fresh: string[] = [];
    for (const code of wanted) {
      const shared = inFlight.get(code);
      if (shared) waits.set(code, shared);
      else fresh.push(code);
    }
    if (fresh.length > 0) {
      const call = highlight(fresh, signal).catch(() => null);
      fresh.forEach((code, index) => {
        const result: Promise<Highlighting> = call.then((lists) => {
          if (inFlight.get(code) === result) inFlight.delete(code);
          return settleHighlighting(code, spansAt(lists, index), signal, painted, use);
        });
        inFlight.set(code, result);
        waits.set(code, result);
      });
    }
    const unsent: string[] = [];
    for (const [code, result] of waits) {
      const highlighting = await result;
      if (highlighting.kind === "painted") {
        html.set(code, highlighting.html);
        cached ||= highlighting.cached;
        painted.get(code, use);
      } else if (highlighting.kind === "unsent") unsent.push(code);
    }
    wanted = unsent;
  }
  return cached;
}

function spansAt(lists: unknown, index: number): Span[] | undefined {
  try {
    if (!Array.isArray(lists)) return undefined;
    const list: unknown = lists[index];
    if (!Array.isArray(list)) return undefined;
    const items: readonly unknown[] = list;
    const spans: Span[] = [];
    for (const item of items) {
      if (typeof item !== "object" || item === null || !("type" in item && "start" in item && "end" in item)) {
        return undefined;
      }
      const { type, start, end } = item;
      if (typeof type !== "string" || typeof start !== "number" || typeof end !== "number") return undefined;
      spans.push({ type, start, end });
    }
    return spans;
  } catch {
    return undefined;
  }
}

function settleHighlighting(
  code: string,
  spans: readonly Span[] | undefined,
  signal: AbortSignal | undefined,
  painted: Lru<string, string>,
  use: number,
): Highlighting {
  if (spans === undefined) return { kind: "failed" };
  if (spans.length === 0 && signal?.aborted) return { kind: "unsent" };
  const html = paint(code, spans);
  const cached = spans.length > 0;
  if (cached) painted.set(code, html, use);
  return { kind: "painted", html, cached };
}

function setPainted(token: Tokens.Code, html: string): void {
  token.text = html;
  token.escaped = true;
}

type Writing = "html" | "slug" | "text";

interface Markdown {
  markdown: Marked;
  frontmatter: Frontmatter;
  footnotes: Footnotes;
  parse(document: Token[], section: Token | undefined, end: Token[], reserved: readonly string[], use: number): Parsed;
}

interface Parsed {
  prelude: string;
  blocks: PageBlock[];
  notes: string;
  endLine: number;
  balanced: boolean;
  headings: OutlineHeading[];
}

function markdownFor(formulaBudget: number, renders: Renders): Markdown {
  // marked creates a parser per document, so keying the slug counters by it keeps them per document.
  const slugsByParser = new WeakMap<object, Map<string, number>>();
  const codeBlocksByParser = new WeakMap<object, number>();
  let headings: OutlineHeading[] = [];
  let writing: Writing = "html";
  const plain = (): boolean => writing !== "html";
  const nesting = nestingLimit();
  const notes = footnotes(plain, nesting.level);
  const front = frontmatter();
  const emoji = emojiExtension(() => writing === "slug");
  let parsing: number | undefined;
  const renderFormula = formulaRenderer(formulaBudget, renders, () => parsing);
  const math = mathExtension(plain, renderFormula);
  const writingAs = <T>(mode: Writing, write: () => T): T => {
    const outer = writing;
    writing = mode;
    try {
      return write();
    } finally {
      writing = outer;
    }
  };
  const headingText = new TextRenderer();
  headingText.html = () => "";
  const textOf = (parser: Parser, tokens: Token[], mode: "slug" | "text"): string =>
    writingAs(mode, () => unescapeHtml(parser.parseInline(tokens, headingText)));
  const extensions = [
    front.extension,
    markedGitHubAlerts(alertOptions),
    emoji.extension,
    math.extension,
    textRuns(emoji.starts + math.starts),
    notes.extension,
    lineMarkers,
    nesting.extension,
  ];
  const elements = new RawElements();
  const markdown = new Marked(...extensions, {
    gfm: true,
    renderer: {
      html(token) {
        return filterHtml(filterTags(token.text), elements);
      },
      text(token) {
        // After an inline <pre>, <code>, <kbd> or <script> tag, marked passes text on as raw HTML.
        if (token.type === "text" && token.escaped === true && !token.tokens) {
          return filterHtml(filterTags(token.text), elements);
        }
        return false;
      },
      link(token) {
        if (isDroppedUrl(token.href) || isBareFtpLink(token)) return this.parser.parseInline(token.tokens);
        return Renderer.prototype.link.call(this, { ...token, href: inPageHref(token.href) });
      },
      image(token) {
        const dropped = isDroppedUrl(token.href);
        // marked writes the alt text with its text renderer, which writes extension tokens as the page would.
        const html = writingAs("text", () =>
          Renderer.prototype.image.call(this, dropped ? { ...token, href: "" } : token),
        );
        return dropped ? html.replace(/^<img src=""/, "<img") : html;
      },
      heading({ tokens, depth }) {
        const slugs = slugsByParser.get(this.parser) ?? new Map<string, number>();
        slugsByParser.set(this.parser, slugs);
        const id = uniqueSlug(slugs, slugify(textOf(this.parser, tokens, "slug")));
        const content = this.parser.parseInline(tokens);
        if (id === "") return `<h${depth}>${content}</h${depth}>\n`;
        const text = textOf(this.parser, tokens, "text").trim();
        headings.push({ depth, id, text });
        const anchor = `<a class="anchor" href="#${id}" aria-label="Permalink: ${escapeHtml(text)}">${iconUse("link")}</a>`;
        return `<h${depth} id="${id}">${content}${anchor}</h${depth}>\n`;
      },
      code(token) {
        const formula = isMathBlock(token) ? renderFormula(token.text, true) : null;
        if (formula !== null) return `<div class="math-block">${formula}</div>\n`;
        const image = DIAGRAMS.get(token);
        if (image !== undefined) return `<div class="mermaid">${image}</div>\n`;
        const block = (codeBlocksByParser.get(this.parser) ?? 0) + 1;
        codeBlocksByParser.set(this.parser, block);
        // marked writes the info string's first word as written, where a character reference in it can add classes.
        const word = infoWord(token);
        const plainPre = Renderer.prototype.code.call(this, { ...token, lang: "" }).replace(/\n$/, "");
        const pre = word ? plainPre.replace(/^<pre><code>/, `<pre><code class="language-${escapeHtml(word)}">`) : plainPre;
        return `<div class="code-block">${pre}${copyButton(block)}</div>\n`;
      },
    },
  });
  function parse(
    document: Token[],
    section: Token | undefined,
    end: Token[],
    reserved: readonly string[],
    use: number,
  ): Parsed {
    headings = [];
    parsing = use;
    elements.reset();
    const parser = new ScopedParser(markdown.defaults, elements);
    slugsByParser.set(parser, new Map(reserved.map((id) => [id, 0])));
    const { prelude, groups } = splitAtMarkers(document);
    const [first, ...written] = parser.parseBlocks([prelude, ...groups.map(({ tokens }) => tokens)]);
    const blocks: PageBlock[] = [];
    let holding = false;
    groups.forEach(({ line }, index) => {
      const { html, holds } = written[index] ?? { html: "", holds: false };
      const holder = holding ? blocks.at(-1) : undefined;
      if (holder) holder.html += markerHtml(line) + html;
      else blocks.push({ line, html });
      holding = holds;
    });
    const notes = section ? parser.parse([section]) : "";
    const endLine = end.map(markerLine).find((line) => line !== undefined) ?? 1;
    return { prelude: first?.html ?? "", blocks, notes, endLine, balanced: elements.balanced, headings };
  }
  return { markdown, frontmatter: front, footnotes: notes, parse };
}

class ScopedParser extends Parser {
  readonly #elements: RawElements;

  constructor(options: MarkedOptions, elements: RawElements) {
    super(options);
    this.#elements = elements;
  }

  override parse(tokens: Token[]): string {
    this.#elements.enter();
    const html = super.parse(tokens);
    this.#elements.exit();
    return html;
  }

  parseBlocks(groups: readonly Token[][]): { html: string; holds: boolean }[] {
    const written: { html: string; holds: boolean }[] = [];
    this.#elements.enter();
    for (const group of groups) {
      const html = super.parse(group);
      written.push({ html, holds: this.#elements.holds() });
    }
    this.#elements.exit();
    return written;
  }

  override parseInline(tokens: Token[], renderer?: Renderer | TextRenderer): string {
    if (renderer !== undefined && renderer !== this.renderer) return super.parseInline(tokens, renderer);
    this.#elements.enter();
    const html = super.parseInline(tokens);
    this.#elements.exit();
    return html;
  }
}

function copyButton(block: number): string {
  const icons = `<span class="copy-icon">${iconUse("copy")}</span><span class="copied-icon">${iconUse("check")}</span>`;
  return `<a class="copy" href="${copyHref(block)}" role="button" aria-label="Copy">${icons}</a>`;
}

// Puts <!--line:N--> before each top-level block, N being its 1-based source line, and one after the last block
// at the line count + 1. Comments are not elements, so the CSS and the visible page stay the same.
function markLines<T extends Token[]>(tokens: T): T {
  const marked: Token[] = [];
  let line = 1;
  for (const token of tokens) {
    if (token.type !== "space") marked.push(lineMarker(line));
    marked.push(token);
    line += newlines(token.raw);
  }
  const last = tokens.at(-1);
  marked.push(lineMarker(last && !last.raw.endsWith("\n") ? line + 1 : line));
  // Rewrites in place so the array keeps the lexer's `links` property. A loop, because spreading tens of thousands
  // of tokens into one call exceeds the engine's argument limit.
  tokens.length = 0;
  for (const token of marked) tokens.push(token);
  return tokens;
}

function newlines(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}

const LINE_MARKER = "lineMarker";

const lineMarkers: MarkedExtension = {
  extensions: [
    {
      name: LINE_MARKER,
      renderer: (token) => {
        const line = markerLine(token);
        return line === undefined ? "" : markerHtml(line);
      },
    },
  ],
};

function lineMarker(line: number): Tokens.Generic {
  return { type: LINE_MARKER, raw: "", line };
}

function markerLine(token: Token): number | undefined {
  if (token.type !== LINE_MARKER || !("line" in token)) return undefined;
  const { line } = token;
  return typeof line === "number" ? line : undefined;
}

function splitAtMarkers(tokens: Token[]): { prelude: Token[]; groups: { line: number; tokens: Token[] }[] } {
  const prelude: Token[] = [];
  const groups: { line: number; tokens: Token[] }[] = [];
  for (const token of tokens) {
    const line = markerLine(token);
    if (line !== undefined) groups.push({ line, tokens: [] });
    else (groups.at(-1)?.tokens ?? prelude).push(token);
  }
  return { prelude, groups };
}

const DISALLOWED_TAG =
  /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[ \t\n\v\f\r>]|\/>|$))/gi;

function filterTags(html: string): string {
  return html.replace(DISALLOWED_TAG, "&lt;");
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

function uniqueSlug(seen: Map<string, number>, base: string): string {
  let slug = base;
  while (seen.has(slug)) {
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    slug = `${base}-${count}`;
  }
  seen.set(slug, 0);
  return slug;
}

function isCode(token: Token): token is Tokens.Code {
  return token.type === "code";
}

function paint(code: string, spans: readonly Span[]): string {
  const html: string[] = [];
  const ending = code.endsWith("\n") ? "\n" : "";
  const body = code.slice(0, code.length - ending.length);
  let cursor = 0;
  for (const { type, start, end } of spans) {
    if (!SPAN_TYPE.test(type) || !Number.isInteger(start) || !Number.isInteger(end)) continue;
    const from = Math.max(characterStart(code, start), cursor);
    const reach = characterStart(code, end);
    if (reach > code.length) continue;
    const to = Math.min(reach, body.length);
    if (to <= from) continue;
    if (from > cursor) html.push(escapeHtml(body.slice(cursor, from)));
    const text = escapeHtml(body.slice(from, to));
    if (type === "plain") html.push(text);
    else html.push(`<span class="t-${type}">`, text, "</span>");
    cursor = to;
  }
  html.push(escapeHtml(body.slice(cursor)), ending);
  return html.join("");
}

const SPAN_TYPE = /^[a-z]+$/;

function paintDiff(code: string): string {
  return code
    .split("\n")
    .map((line) => {
      const type = diffLineType(line);
      return type ? `<span class="t-${type}">${escapeHtml(line)}</span>` : escapeHtml(line);
    })
    .join("\n");
}

function diffLineType(line: string): string | undefined {
  if (/^(?:\+\+\+|---|diff |index )/.test(line)) return "meta";
  if (line.startsWith("+")) return "inserted";
  if (line.startsWith("-")) return "deleted";
  if (line.startsWith("@@")) return "hunk";
  return undefined;
}

function characterStart(code: string, offset: number): number {
  if (offset <= 0) return offset;
  const low = code.charCodeAt(offset);
  const high = code.charCodeAt(offset - 1);
  return low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff ? offset - 1 : offset;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

function unescapeHtml(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity);
}

function stylesheet(colors: PageColors): string {
  const { bg, fg, muted, accent, hairline, field, red, green, yellow, magenta, cyan, scheme } = colors;
  const otherScheme = scheme === "dark" ? "light" : "dark";
  return `
  :root { color-scheme: ${scheme}; }
  html, body { margin: 0; background: ${bg}; color: ${fg}; }
  body { font: 15px/1.6 ${BODY_FONT}; padding: 28px 36px 64px; max-width: 860px; }
  h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.5em 0 0.5em; font-weight: 600; }
  h1 { font-size: 1.8em; padding-bottom: 0.3em; border-bottom: 1px solid ${hairline}; }
  h2 { font-size: 1.35em; padding-bottom: 0.25em; border-bottom: 1px solid ${hairline}; }
  h3 { font-size: 1.1em; } h4, h5, h6 { font-size: 1em; } h6 { color: ${muted}; }
  h1, h2, h3, h4, h5, h6 { position: relative; }
  .anchor[href] { position: absolute; left: -24px; top: 0; width: 24px; height: 1.25em; display: flex; align-items: center; opacity: 0; color: ${fg}; }
  .anchor svg { fill: currentColor; }
  h1:hover > .anchor, h2:hover > .anchor, h3:hover > .anchor, h4:hover > .anchor, h5:hover > .anchor, h6:hover > .anchor, .anchor:focus-visible { opacity: 1; }
  main > :first-child { margin-top: 0; }
  p, ul, ol, pre, table, blockquote, .markdown-alert { margin: 0 0 1em; }
  ul, ol { padding-left: 2em; } ol ol { list-style-type: lower-roman; } ol ol ol { list-style-type: lower-alpha; }
  li + li { margin-top: 0.25em; } li > ul, li > ol { margin: 0.25em 0 0; }
  dl { margin: 0 0 1em; } dt { font-weight: 600; font-style: italic; margin-top: 1em; } dd { margin: 0 0 1em; padding-left: 1em; }
  details { margin: 0 0 1em; } summary { cursor: pointer; } details[open] > summary { margin-bottom: 0.5em; }
  kbd { font: 12px/1 ${MONO_FONT}; padding: 3px 5px; border: 1px solid ${hairline}; border-bottom-width: 2px; border-radius: 4px; background: ${field}; }
  mark { background: ${yellow}; color: ${bg}; }
  li:has(> input[type="checkbox"]), li:has(> p > input[type="checkbox"]) { list-style: none; }
  li > input[type="checkbox"], li > p > input[type="checkbox"] { margin: 0 0.4em 0 -1.3em; }
  a[href] { color: ${accent}; text-decoration: none; } a[href]:hover { text-decoration: underline; }
  code, pre { font: 13px/1.5 ${MONO_FONT}; }
  code { background: ${field}; padding: 0.1em 0.35em; border-radius: 4px; }
  pre { background: ${field}; padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  .code-block { position: relative; margin: 0 0 1em; } .code-block > pre { margin: 0; }
  .copy[href] { position: absolute; top: 6px; right: 6px; display: flex; padding: 6px; border: 1px solid ${hairline}; border-radius: 6px; background: ${field}; color: ${muted}; opacity: 0; }
  .copy[href]:hover { color: ${fg}; text-decoration: none; }
  .copy svg { fill: currentColor; } .copy .copied-icon, .copy.copied .copy-icon { display: none; }
  .copy.copied .copied-icon { display: flex; } .copy.copied[href] { color: ${green}; }
  .code-block:hover > .copy, .copy:focus-visible, .copy.copied { opacity: 1; }
  blockquote { color: ${muted}; border-left: 3px solid ${hairline}; margin-left: 0; padding-left: 14px; }
  hr { border: 0; border-top: 1px solid ${hairline}; margin: 2em 0; }
  table { border-collapse: collapse; display: block; max-width: 100%; overflow-x: auto; }
  th, td { border: 1px solid ${hairline}; padding: 6px 12px; }
  th { font-weight: 600; } tr:nth-child(2n) td { background: ${field}; }
  img { max-width: 100%; height: auto; }
  main > img { display: block; margin: 0 0 1em; }
  .mermaid { margin: 0 0 1em; text-align: center; } .mermaid img { max-width: 100%; height: auto; }
  .math-block { margin: 0 0 1em; overflow-x: auto; overflow-y: hidden; }
  .katex-display { overflow-x: auto; overflow-y: hidden; } .math-block > .katex-display { margin: 0; }
  img[src$="#gh-${otherScheme}-mode-only"] { display: none; }
  img[align="left"] { margin-right: 1em; } img[align="right"] { margin-left: 1em; }
  .outline-toggle { position: fixed; top: 8px; right: 8px; display: flex; padding: 6px; border: 1px solid ${hairline}; border-radius: 6px; background: ${field}; color: ${muted}; cursor: pointer; }
  .outline-toggle:hover, .outline-toggle:focus-visible { color: ${fg}; } .outline-toggle svg { fill: currentColor; }
  .outline { position: fixed; inset: 44px 8px auto auto; margin: 0; padding: 6px 0; max-width: min(360px, calc(100vw - 16px)); max-height: calc(100vh - 60px); overflow-y: auto; background: ${bg}; color: ${fg}; border: 1px solid ${hairline}; border-radius: 6px; font-size: 14px; }
  .outline ul { list-style: none; margin: 0; padding: 0; } .outline li + li { margin-top: 0; }
  .outline a[href] { display: block; padding: 3px 12px; color: ${fg}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .outline a[href]:hover { background: ${field}; text-decoration: none; }
  .outline-level-1 a[href] { padding-left: 28px; } .outline-level-2 a[href] { padding-left: 44px; } .outline-level-3 a[href] { padding-left: 60px; }
  .outline-level-4 a[href] { padding-left: 76px; } .outline-level-5 a[href] { padding-left: 92px; }
  .footnotes { font-size: 0.85em; color: ${muted}; border-top: 1px solid ${hairline}; margin-top: 2em; padding-top: 1em; }
  .sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  .markdown-alert { border-left: 3px solid var(--alert); padding: 2px 0 2px 14px; }
  .markdown-alert-title { display: flex; align-items: center; gap: 8px; color: var(--alert); font-weight: 600; margin-bottom: 0.4em; }
  .markdown-alert-icon { display: flex; } .markdown-alert-icon svg { fill: currentColor; }
  .markdown-alert-content > :first-child { margin-top: 0; } .markdown-alert-content > :last-child { margin-bottom: 0; }
  .markdown-alert-note { --alert: ${accent}; } .markdown-alert-tip { --alert: ${green}; }
  .markdown-alert-important { --alert: ${magenta}; } .markdown-alert-warning { --alert: ${yellow}; }
  .markdown-alert-caution { --alert: ${red}; }
  .t-comment { color: ${muted}; font-style: italic; } .t-string { color: ${green}; }
  .t-number, .t-constant { color: ${yellow}; } .t-keyword { color: ${magenta}; }
  .t-type { color: ${cyan}; } .t-function { color: ${accent}; }
  .t-inserted { color: ${green}; } .t-deleted { color: ${red}; } .t-hunk { color: ${cyan}; } .t-meta { color: ${muted}; }
`;
}
