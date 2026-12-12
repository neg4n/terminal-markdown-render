import type { MarkedExtension, Token, Tokens } from "marked";

import { escapeHtml } from "./html";
import type { NestingLimit } from "./nesting";
import { pageOf } from "./page-writing";

interface Definition {
  readonly label: string;
  readonly content: Token[];
  references: string[];
  number: number;
}

interface Reference {
  readonly label: string;
  readonly number: number;
  readonly id: string;
}

export interface Citations {
  cite(token: Token): void;
  section(walk: (content: Token[]) => void): Tokens.Generic | undefined;
}

export interface Footnotes {
  extension: MarkedExtension;
  citations(tokens: Token[]): Citations | undefined;
  ids(section: Tokens.Generic): string[];
}

const SECTION_ID = "footnote-label";

const DEFINITION = /^ {0,3}\[\^([^\]\s]{1,200})\]:[ \t]*/;
const REFERENCE = /^\[\^([^\]\s]{1,200})\]/;
const INDENTED = /^(?: {4}|\t)/;
const BLANK = /^[ \t]*$/;
const INTERRUPT = /^ {0,3}(?:[-*+] |\d{1,9}[.)] |#{1,6}(?:[ \t]|$)|>|```|~~~|<|\||(?:[-*_][ \t]*){3,}$)/;

export function footnotes(level: NestingLimit["level"]): Footnotes {
  const definitionsByDocument = new WeakMap<Token[], Map<string, Definition>>();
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
          if (pageOf(this.parser).writing !== "html") return String(reference.number);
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

function normalize(label: string): string {
  return label.toLowerCase();
}

interface DefinitionSource {
  label: string;
  raw: string;
  text: string;
}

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
  end: number;
}

function lineAt(src: string, start: number): Line {
  const newline = src.indexOf("\n", start);
  return newline < 0
    ? { text: src.slice(start), start, end: src.length }
    : { text: src.slice(start, newline), start, end: newline + 1 };
}
