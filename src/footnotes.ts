import type { MarkedExtension, Token, Tokens } from "marked";

import { escapeHtml } from "./html";
import type { NestingLimit } from "./nesting";

interface Definition {
  // As written in the definition; ids and links are made from it.
  readonly label: string;
  readonly content: Token[];
  // The ids of the references that count, in order, from `section`.
  references: string[];
  // Its place among the listed notes, 0 while it is not listed.
  number: number;
}

interface Reference {
  readonly label: string;
  readonly number: number;
  // As the browser reads it.
  readonly id: string;
}

// The references of one document, numbered as the document's walk meets them.
export interface Citations {
  // Called with each token of the document's text and every token inside it, in reading order.
  cite(token: Token): void;
  // Calls `walk` with the content of each listed note, in turn, after the document's text: a listed note can
  // reference further notes, which are listed after it. `walk` cites each token inside. Gives the section that lists
  // the referenced notes, or undefined if none is.
  section(walk: (content: Token[]) => void): Tokens.Generic | undefined;
}

export interface Footnotes {
  extension: MarkedExtension;
  // The citations of the document lexed into `tokens`, or undefined when it defines no note, so no token in it is a
  // reference.
  citations(tokens: Token[]): Citations | undefined;
  // The ids the section and the references to its notes take, as the browser reads them.
  ids(section: Tokens.Generic): string[];
}

const SECTION_ID = "footnote-label";

// A label is at most 200 characters, so a line of `[^` that never closes is not read to its end at every `[`.
const DEFINITION = /^ {0,3}\[\^([^\]\s]{1,200})\]:[ \t]*/;
const REFERENCE = /^\[\^([^\]\s]{1,200})\]/;
const INDENTED = /^(?: {4}|\t)/;
const BLANK = /^[ \t]*$/;
// Lines that start a block of their own instead of continuing a definition's first paragraph.
const INTERRUPT = /^ {0,3}(?:[-*+] |\d{1,9}[.)] |#{1,6}(?:[ \t]|$)|>|```|~~~|<|\||(?:[-*_][ \t]*){3,}$)/;

// GitHub's footnotes: `[^name]` references and `[^name]: text` definitions, with continuation lines indented by four
// spaces or a tab. Definitions render where they are as nothing, and the referenced ones are listed in `section`.
// Notes are numbered by their first reference in the document's text, in reading order. The references in a note
// count once the note is listed, so a note referenced only from a note that is not listed is not listed either.
// The token objects are keys into these maps, so the renderers read typed data instead of marked's untyped fields.
// While `plain()` is true a reference renders as its number alone, which heading slugs are made from. A definition's
// content is lexed one `level` deeper, so a definition inside a definition counts against the nesting limit.
export function footnotes(plain: () => boolean, level: NestingLimit["level"]): Footnotes {
  const definitionsByDocument = new WeakMap<Token[], Map<string, Definition>>();
  // The note a reference token points to, from lexing, and its number and occurrence, from `section`.
  const targets = new WeakMap<object, Definition>();
  const references = new WeakMap<object, Reference>();
  const sections = new WeakMap<Tokens.Generic, readonly Definition[]>();

  function definitionsFor(document: Token[]): Map<string, Definition> {
    const definitions = definitionsByDocument.get(document) ?? new Map<string, Definition>();
    definitionsByDocument.set(document, definitions);
    return definitions;
  }

  const extension: MarkedExtension = {
    extensions: [
      {
        name: "footnoteDefinition",
        level: "block",
        tokenizer(src) {
          const definition = readDefinition(src);
          if (!definition) return undefined;
          const definitions = definitionsFor(this.lexer.tokens);
          const key = normalize(definition.label);
          const content = level(this.lexer, () => this.lexer.blockTokens(definition.text, []));
          // As in cmark-gfm, the first definition of a label wins.
          if (!definitions.has(key)) definitions.set(key, { label: definition.label, content, references: [], number: 0 });
          return { type: "footnoteDefinition", raw: definition.raw };
        },
        renderer: () => "",
      },
      {
        name: "footnoteReference",
        level: "inline",
        // No `start`: marked's text runs already end before a `[`, and a `start` would search the rest of the
        // paragraph at every token.
        tokenizer(src) {
          const match = REFERENCE.exec(src);
          const label = match?.[1];
          if (!match || label === undefined) return undefined;
          const definition = definitionsFor(this.lexer.tokens).get(normalize(label));
          if (!definition) return undefined;
          const token = { type: "footnoteReference", raw: match[0] };
          targets.set(token, definition);
          return token;
        },
        renderer(token) {
          const reference = references.get(token);
          if (!reference) return false;
          if (plain()) return String(reference.number);
          return (
            `<sup><a href="#fn-${escapeHtml(reference.label)}" id="${escapeHtml(reference.id)}" data-footnote-ref ` +
            `aria-describedby="footnote-label">${reference.number}</a></sup>`
          );
        },
      },
      {
        name: "footnotes",
        renderer(token) {
          const cited = sections.get(token);
          if (!cited) return false;
          const items = cited.map((definition, index) => item(definition, index + 1, this.parser.parse(definition.content)));
          return (
            `<section data-footnotes class="footnotes"><h2 id="${SECTION_ID}" class="sr-only">Footnotes</h2>\n` +
            `<ol>\n${items.join("")}</ol>\n</section>\n`
          );
        },
      },
    ],
  };

  function citations(tokens: Token[]): Citations | undefined {
    if ((definitionsByDocument.get(tokens)?.size ?? 0) === 0) return undefined;
    const cited: Definition[] = [];
    const used = new Set<string>();
    const cite = (token: Token): void => {
      const definition = targets.get(token);
      if (!definition) return;
      if (definition.number === 0) definition.number = cited.push(definition);
      // The second reference to `x` is `fnref-x-2`, which the first reference to `x-2` would also be.
      const occurrence = definition.references.length + 1;
      const id = uniqueId(used, `fnref-${definition.label}${occurrence > 1 ? `-${occurrence}` : ""}`);
      definition.references.push(id);
      references.set(token, { label: definition.label, number: definition.number, id });
    };
    const section = (walk: (content: Token[]) => void): Tokens.Generic | undefined => {
      for (let index = 0; index < cited.length; index++) {
        const definition = cited[index];
        if (definition) walk(definition.content);
      }
      if (cited.length === 0) return undefined;
      const token = { type: "footnotes", raw: "", tokens: cited.flatMap((definition) => definition.content) };
      sections.set(token, cited);
      return token;
    };
    return { cite, section };
  }

  function ids(section: Tokens.Generic): string[] {
    const reserved = [SECTION_ID];
    for (const { label, references } of sections.get(section) ?? []) reserved.push(`fn-${label}`, ...references);
    return reserved;
  }

  return { extension, citations, ids };
}

function uniqueId(used: Set<string>, base: string): string {
  let id = base;
  for (let count = 1; used.has(id); count++) id = `${base}-${count}`;
  used.add(id);
  return id;
}

// GitHub ends the note's last paragraph with the back links, or puts them after its last block when that is not a
// paragraph. Each further reference gets its own back link, marked with its occurrence.
function item(definition: Definition, number: number, html: string): string {
  const label = escapeHtml(definition.label);
  const backLinks = definition.references.map((id, index) => {
    const suffix = index === 0 ? "" : `-${index + 1}`;
    const mark = index === 0 ? "↩" : `↩<sup>${index + 1}</sup>`;
    return (
      `<a href="#${escapeHtml(id)}" data-footnote-backref ` +
      `aria-label="Back to reference ${number}${suffix}">${mark}</a>`
    );
  }).join(" ");
  const content = html.trimEnd();
  const body = content.endsWith("</p>")
    ? `${content.slice(0, -"</p>".length)} ${backLinks}</p>`
    : `${content}\n${backLinks}`;
  return `<li id="fn-${label}">\n${body}\n</li>\n`;
}

// Labels match without regard to case, as link labels do.
function normalize(label: string): string {
  return label.toLowerCase();
}

interface DefinitionSource {
  label: string;
  // The lines the definition takes in the source, newline included.
  raw: string;
  // Its content with the continuation indent removed.
  text: string;
}

// A definition is its first line, the lines indented by four spaces or a tab that follow it, blank lines between
// those, and lines that lazily continue its first paragraph. Lines are read one at a time from the start of `src`,
// which holds the rest of the document.
function readDefinition(src: string): DefinitionSource | undefined {
  const start = DEFINITION.exec(src);
  const label = start?.[1];
  if (!start || label === undefined) return undefined;
  const first = lineAt(src, start[0].length);
  let text = first.text + "\n";
  let end = first.end;
  let blanks = "";
  let inFirstParagraph = true;
  for (let line = lineAt(src, end); line.start < src.length; line = lineAt(src, line.end)) {
    if (BLANK.test(line.text)) {
      blanks += "\n";
      continue;
    }
    if (INDENTED.test(line.text)) {
      inFirstParagraph &&= blanks === "";
      text += blanks + line.text.replace(INDENTED, "") + "\n";
    } else if (blanks === "" && inFirstParagraph && !DEFINITION.test(line.text) && !INTERRUPT.test(line.text)) {
      text += line.text + "\n";
    } else {
      break;
    }
    blanks = "";
    end = line.end;
  }
  return { label, raw: src.slice(0, end), text };
}

interface Line {
  text: string;
  start: number;
  // Where the next line starts.
  end: number;
}

function lineAt(src: string, start: number): Line {
  const newline = src.indexOf("\n", start);
  return newline < 0
    ? { text: src.slice(start), start, end: src.length }
    : { text: src.slice(start, newline), start, end: newline + 1 };
}
