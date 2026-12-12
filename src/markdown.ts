import { Marked, Parser, Renderer, TextRenderer } from "marked";
import type { MarkedExtension, MarkedOptions, Token, Tokens } from "marked";

import { alertOptions } from "./alerts";
import { infoWord, isMathBlock } from "./code-fences";
import { copyHref } from "./copy";
import { emojiExtension } from "./emoji";
import { footnotes, type Footnotes } from "./footnotes";
import { frontmatter, type Frontmatter } from "./frontmatter";
import { escapeHtml } from "./html";
import { iconUse } from "./icons";
import type { Renders } from "./lru";
import { markedGitHubAlerts } from "./marked-github-markdown-alerts";
import { formulaRenderer, mathExtension } from "./math";
import { nestingLimit } from "./nesting";
import type { OutlineHeading } from "./outline";
import { markerHtml, type PageBlock } from "./page-parts";
import { RawElements } from "./raw-elements";
import type { PreparedCode } from "./render";
import { filterHtml } from "./sanitize";
import { textRuns } from "./text-runs";
import { inPageHref, isBareFtpLink, isDroppedUrl } from "./urls";

type Writing = "html" | "slug" | "text";

export interface Markdown {
  markdown: Marked;
  frontmatter: Frontmatter;
  footnotes: Footnotes;
  parse(
    document: Token[],
    section: Token | undefined,
    end: Token[],
    reserved: readonly string[],
    use: number,
    code: PreparedCode,
  ): Parsed;
}

export interface Parsed {
  blocks: PageBlock[];
  notes: string;
  endLine: number;
  balanced: boolean;
  headings: OutlineHeading[];
}

export function createMarkdown(formulaBudget: number, renders: Renders): Markdown {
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
  let parsing = 0;
  let prepared: PreparedCode = { painted: new Map(), images: new Map() };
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
        const image = prepared.images.get(token);
        if (image !== undefined) return `<div class="mermaid">${image}</div>\n`;
        const block = (codeBlocksByParser.get(this.parser) ?? 0) + 1;
        codeBlocksByParser.set(this.parser, block);
        // marked writes the info string's first word as written, where a character reference in it can add classes.
        const word = infoWord(token);
        const painted = prepared.painted.get(token);
        const written = painted === undefined ? token : { ...token, text: painted, escaped: true };
        const plainPre = Renderer.prototype.code.call(this, { ...written, lang: "" }).replace(/\n$/, "");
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
    code: PreparedCode,
  ): Parsed {
    headings = [];
    parsing = use;
    prepared = code;
    elements.reset();
    const parser = new ScopedParser(markdown.defaults, elements);
    slugsByParser.set(parser, new Map(reserved.map((id) => [id, 0])));
    const groups = splitAtMarkers(document);
    const written = parser.parseBlocks(groups.map(({ tokens }) => tokens));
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
    return { blocks, notes, endLine, balanced: elements.balanced, headings };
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
export function markLines<T extends Token[]>(tokens: T): T {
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

// marked writes a space token as "", and markLines marks every other token, so the tokens before the first marker
// write nothing.
function splitAtMarkers(tokens: Token[]): { line: number; tokens: Token[] }[] {
  const groups: { line: number; tokens: Token[] }[] = [];
  for (const token of tokens) {
    const line = markerLine(token);
    if (line !== undefined) groups.push({ line, tokens: [] });
    else groups.at(-1)?.tokens.push(token);
  }
  return groups;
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

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" };

function unescapeHtml(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity);
}
