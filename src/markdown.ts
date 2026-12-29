import { Marked, Renderer, TextRenderer } from "marked";
import type { Parser, Token } from "marked";

import { alertOptions } from "./alerts";
import { infoWord, isMathBlock } from "./code-fences";
import { copyHref } from "./page-links";
import { emojiExtension } from "./emoji";
import { emphasisLimit } from "./emphasis";
import { footnotes, type Footnotes } from "./footnotes";
import { frontmatter, type Frontmatter } from "./frontmatter";
import { escapeHtml } from "./html";
import { iconUse } from "./icons";
import type { Renders } from "./lru";
import { markedGitHubAlerts } from "marked-github-markdown-alerts";
import { formulaRenderer, mathExtension } from "./math";
import { nestingLimit } from "./nesting";
import type { OutlineHeading } from "./outline";
import { markerHtml, type PageBlock } from "./page-parts";
import { pageOf, PageParser, type PageWriting } from "./page-writing";
import { filterHtml } from "./sanitize";
import type { SourceBlock } from "./source-blocks";
import { textRuns } from "./text-runs";
import { inPageHref, isBareFtpLink, isDroppedUrl } from "./urls";

export interface Markdown {
  frontmatter: Frontmatter;
  footnotes: Footnotes;
  lex(body: string): Token[];
  walk(tokens: Token[], visit: (token: Token) => void): void;
  write(blocks: readonly SourceBlock[], section: Token | undefined, page: PageWriting): Written;
}

export interface Written {
  blocks: PageBlock[];
  notes: string;
  balanced: boolean;
  headings: OutlineHeading[];
}

export function createMarkdown(formulaBudget: number, renders: Renders): Markdown {
  const nesting = nestingLimit();
  const notes = footnotes(nesting.level);
  const front = frontmatter();
  const emoji = emojiExtension();
  const renderFormula = formulaRenderer(formulaBudget, renders);
  const math = mathExtension(renderFormula);
  const headingText = new TextRenderer();
  headingText.html = () => "";
  const textOf = (parser: Parser, tokens: Token[], mode: "slug" | "text"): string =>
    pageOf(parser).as(mode, () => unescapeHtml(parser.parseInline(tokens, headingText)));
  const extensions = [
    front.extension,
    markedGitHubAlerts(alertOptions),
    emoji.extension,
    math.extension,
    textRuns(emoji.starts + math.starts),
    notes.extension,
    nesting.extension,
    emphasisLimit,
  ];
  const markdown = new Marked(...extensions, {
    gfm: true,
    renderer: {
      html(token) {
        return filterHtml(gfmTagfilter(token.text), pageOf(this.parser));
      },
      text(token) {
        // After an inline <pre>, <code>, <kbd> or <script> tag, marked passes text on as raw HTML.
        if (token.type === "text" && token.escaped === true && !token.tokens) {
          return filterHtml(gfmTagfilter(token.text), pageOf(this.parser));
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
        const html = pageOf(this.parser).as("text", () =>
          Renderer.prototype.image.call(this, dropped ? { ...token, href: "" } : token),
        );
        return dropped ? withoutSrc(html) : html;
      },
      heading({ tokens, depth }) {
        const page = pageOf(this.parser);
        const id = uniqueSlug(page.ids, slugify(textOf(this.parser, tokens, "slug")));
        const content = this.parser.parseInline(tokens);
        if (id === "") return `<h${depth}>${content}</h${depth}>\n`;
        const text = textOf(this.parser, tokens, "text").trim();
        page.headings.push({ depth, id, text });
        const anchor = `<a class="anchor" href="#${id}" aria-label="Permalink: ${escapeHtml(text)}">${iconUse("link")}</a>`;
        return `<h${depth} id="${id}">${content}${anchor}</h${depth}>\n`;
      },
      code(token) {
        const page = pageOf(this.parser);
        const formula = isMathBlock(token) ? renderFormula(token.text, true, page) : null;
        if (formula !== null) return `<div class="math-block">${formula}</div>\n`;
        const image = page.code.images.get(token);
        if (image !== undefined) return `<div class="mermaid">${image}</div>\n`;
        page.codeBlocks += 1;
        // marked writes the info string's first word as written, where a character reference in it can add classes.
        const word = infoWord(token);
        const painted = page.code.painted.get(token);
        const written = painted === undefined ? token : { ...token, text: painted, escaped: true };
        const plainPre = Renderer.prototype.code.call(this, { ...written, lang: "" }).replace(/\n$/, "");
        const pre = word ? plainPre.replace(/^<pre><code>/, `<pre><code class="language-${escapeHtml(word)}">`) : plainPre;
        const block = page.code.drawing.has(token) ? "code-block drawing" : "code-block";
        return `<div class="${block}">${pre}${copyButton(page.codeBlocks)}</div>\n`;
      },
    },
  });
  return {
    frontmatter: front,
    footnotes: notes,
    lex(body) {
      nesting.refuseEarly(body);
      return markdown.lexer(body);
    },
    walk(tokens, visit) {
      const extensionWalk = markdown.defaults.walkTokens;
      markdown.walkTokens(tokens, (token) => {
        extensionWalk?.(token);
        visit(token);
      });
    },
    write(sourceBlocks, section, page) {
      const parser = new PageParser(markdown.defaults, page);
      const written = parser.parseBlocks(sourceBlocks.map(({ tokens }) => tokens));
      const blocks: PageBlock[] = [];
      let open = false;
      sourceBlocks.forEach(({ line }, index) => {
        const { html, leavesOpen } = written[index] ?? { html: "", leavesOpen: false };
        const holder = open ? blocks.at(-1) : undefined;
        if (holder) holder.html += markerHtml(line) + html;
        else blocks.push({ line, html });
        open = leavesOpen;
      });
      const notes = section ? parser.parse([section]) : "";
      return { blocks, notes, balanced: page.elements.balance.balanced, headings: page.headings };
    },
  };
}

function copyButton(block: number): string {
  const icons = `<span class="copy-icon">${iconUse("copy")}</span><span class="copied-icon">${iconUse("check")}</span>`;
  return `<a class="copy" href="${copyHref(block)}" role="button" aria-label="Copy">${icons}</a>`;
}

// marked exports neither its escape nor its cleanUrl, so its image tag is written by marked and the empty
// `src` it was given for a dropped URL is taken off again.
function withoutSrc(imgTag: string): string {
  return imgTag.replace(/^<img src=""/, "<img");
}

const GFM_TAGFILTER =
  /<(?=\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext)(?:[ \t\n\v\f\r>]|\/>|$))/gi;

function gfmTagfilter(html: string): string {
  return html.replace(GFM_TAGFILTER, "&lt;");
}

export function slugify(text: string): string {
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
