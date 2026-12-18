import type { MarkedExtension, Token, Tokens } from "marked";

import { escapeHtml } from "./html";
import type { NestingLimit } from "./nesting";
import { pageOf } from "./page-writing";

interface Definition {
  readonly label: string;
  readonly content: Token[];
}

interface Reference {
  readonly label: string;
  readonly number: number;
  readonly id: string | null;
}

export interface CitedNote {
  readonly definition: Definition;
  readonly number: number;
  readonly references: readonly string[];
}

export interface Citations {
  cite(token: Token): void;
  section(walk: (content: Token[]) => void): Tokens.Generic | undefined;
  reference(token: Token): Reference | undefined;
  cited(): readonly CitedNote[];
  reservedIds(): string[];
}

export interface Footnotes {
  extension: MarkedExtension;
  citations(tokens: Token[]): Citations | undefined;
}

const SECTION_ID = "footnote-label";

const MAX_LABEL_LENGTH = 200;
const LABEL = `[^\\]\\s]{1,${MAX_LABEL_LENGTH}}`;
const DEFINITION = new RegExp(`^ {0,3}\\[\\^(${LABEL})\\]:[ \\t]*`);
const REFERENCE = new RegExp(`^\\[\\^(${LABEL})\\]`);
const INDENTED = /^(?: {4}|\t)/;
const BLANK = /^[ \t]*$/;
const INTERRUPT = /^ {0,3}(?:[-*+] |\d{1,9}[.)] |#{1,6}(?:[ \t]|$)|>|```|~~~|<|\||(?:[-*_][ \t]*){3,}$)/;

export function footnotes(level: NestingLimit["level"]): Footnotes {
  const definitionsByDocument = new WeakMap<Token[], Map<string, Definition>>();
  const targets = new WeakMap<object, Definition>();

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
          if (!definitions.has(key)) definitions.set(key, { label: definition.label, content });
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
          const page = pageOf(this.parser);
          const reference = page.citations?.reference(token);
          if (!reference) return false;
          if (reference.id === null) return "";
          if (page.writing !== "html") return String(reference.number);
          return (
            `<sup><a href="#fn-${escapeHtml(reference.label)}" id="${escapeHtml(reference.id)}" data-footnote-ref ` +
            `aria-describedby="footnote-label">${reference.number}</a></sup>`
          );
        },
      },
      {
        name: "footnotes",
        renderer() {
          const cited = pageOf(this.parser).citations?.cited();
          if (!cited) return false;
          const items = cited.map((note) => item(note, this.parser.parse(note.definition.content)));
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
    return documentCitations(targets);
  }

  return { extension, citations };
}

function documentCitations(targets: WeakMap<object, Definition>): Citations {
  const cited: (CitedNote & { readonly references: string[] })[] = [];
  const notes = new Map<Definition, CitedNote & { readonly references: string[] }>();
  const references = new Map<Token, Reference>();
  const used = new Set<string>();
  const inAltText = new WeakSet<Token>();
  return {
    cite(token) {
      if (token.type === "image" && token.tokens) addAll(token.tokens, inAltText);
      const definition = targets.get(token);
      if (!definition) return;
      let note = notes.get(definition);
      if (!note) {
        note = { definition, number: cited.length + 1, references: [] };
        cited.push(note);
        notes.set(definition, note);
      }
      if (inAltText.has(token)) {
        references.set(token, { label: definition.label, number: note.number, id: null });
        return;
      }
      const occurrence = note.references.length + 1;
      const id = uniqueId(used, `fnref-${definition.label}${occurrence > 1 ? `-${occurrence}` : ""}`);
      note.references.push(id);
      references.set(token, { label: definition.label, number: note.number, id });
    },
    section(walk) {
      for (let index = 0; index < cited.length; index++) {
        const note = cited[index];
        if (note) walk(note.definition.content);
      }
      if (cited.length === 0) return undefined;
      return { type: "footnotes", raw: "", tokens: cited.flatMap(({ definition }) => definition.content) };
    },
    reference(token) {
      return references.get(token);
    },
    cited() {
      return cited;
    },
    reservedIds() {
      if (cited.length === 0) return [];
      return [SECTION_ID, ...cited.flatMap((note) => [`fn-${note.definition.label}`, ...note.references])];
    },
  };
}

function addAll(tokens: readonly Token[], into: WeakSet<Token>): void {
  for (const token of tokens) {
    into.add(token);
    if ("tokens" in token && token.tokens) addAll(token.tokens, into);
  }
}

function uniqueId(used: Set<string>, base: string): string {
  let id = base;
  for (let count = 1; used.has(id); count++) id = `${base}-${count}`;
  used.add(id);
  return id;
}

function item({ definition, number, references }: CitedNote, html: string): string {
  const label = escapeHtml(definition.label);
  const backLinks = references.map((id, index) => {
    const suffix = index === 0 ? "" : `-${index + 1}`;
    const mark = index === 0 ? "↩" : `↩<sup>${index + 1}</sup>`;
    return (
      `<a href="#${escapeHtml(id)}" data-footnote-backref ` +
      `aria-label="Back to reference ${number}${suffix}">${mark}</a>`
    );
  }).join(" ");
  const content = html.trimEnd();
  if (references.length === 0) return `<li id="fn-${label}">\n${content}\n</li>\n`;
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
