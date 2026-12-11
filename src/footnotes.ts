import type { MarkedExtension, Token, Tokens } from "marked";

import { escapeHtml } from "./html";

interface Definition {
  // As written in the definition; ids and links are made from it.
  readonly label: string;
  readonly content: Token[];
  references: number;
  // Its place among the referenced notes, 0 until it is referenced.
  number: number;
}

// One per document: every definition by its normalized label, and the referenced ones in the order of their first
// reference, which gives their numbers.
interface Notes {
  readonly definitions: Map<string, Definition>;
  readonly cited: Definition[];
}

interface Reference {
  readonly label: string;
  readonly number: number;
  // 1 for the first reference to a note, 2 for the second, and so on.
  readonly occurrence: number;
}

export interface Footnotes {
  extension: MarkedExtension;
  // The section that lists the referenced notes of the document lexed into `tokens`, or undefined if none is.
  section(tokens: Token[]): Tokens.Generic | undefined;
}

const DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*/;
const REFERENCE = /^\[\^([^\]\s]+)\]/;
const INDENTED = /^(?: {4}|\t)/;
const BLANK = /^[ \t]*$/;
// Lines that start a block of their own instead of continuing a definition's first paragraph.
const INTERRUPT = /^ {0,3}(?:[-*+] |\d{1,9}[.)] |#{1,6}(?:[ \t]|$)|>|```|~~~|<|\||(?:[-*_][ \t]*){3,}$)/;

// GitHub's footnotes: `[^name]` references and `[^name]: text` definitions, with continuation lines indented by four
// spaces or a tab. Definitions render where they are as nothing, and the referenced ones are listed in `section`.
// The token objects are keys into these maps, so the renderers read typed data instead of marked's untyped fields.
// While `plain()` is true a reference renders as its number alone, which heading slugs are made from.
export function footnotes(plain: () => boolean): Footnotes {
  const notesByDocument = new WeakMap<Token[], Notes>();
  const references = new WeakMap<Tokens.Generic, Reference>();
  const sections = new WeakMap<Tokens.Generic, readonly Definition[]>();

  function notesFor(document: Token[]): Notes {
    const notes = notesByDocument.get(document) ?? { definitions: new Map(), cited: [] };
    notesByDocument.set(document, notes);
    return notes;
  }

  const extension: MarkedExtension = {
    extensions: [
      {
        name: "footnoteDefinition",
        level: "block",
        tokenizer(src) {
          const definition = readDefinition(src);
          if (!definition) return undefined;
          const { definitions } = notesFor(this.lexer.tokens);
          const key = normalize(definition.label);
          const content = this.lexer.blockTokens(definition.text, []);
          // As in cmark-gfm, the first definition of a label wins.
          if (!definitions.has(key)) definitions.set(key, { label: definition.label, content, references: 0, number: 0 });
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
          const notes = notesFor(this.lexer.tokens);
          const definition = notes.definitions.get(normalize(label));
          if (!definition) return undefined;
          if (definition.references === 0) definition.number = notes.cited.push(definition);
          definition.references += 1;
          const token = { type: "footnoteReference", raw: match[0] };
          references.set(token, {
            label: definition.label,
            number: definition.number,
            occurrence: definition.references,
          });
          return token;
        },
        renderer(token) {
          const reference = references.get(token);
          if (!reference) return false;
          if (plain()) return String(reference.number);
          const label = escapeHtml(reference.label);
          const suffix = reference.occurrence > 1 ? `-${reference.occurrence}` : "";
          return (
            `<sup><a href="#fn-${label}" id="fnref-${label}${suffix}" data-footnote-ref ` +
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
            `<section data-footnotes class="footnotes"><h2 id="footnote-label" class="sr-only">Footnotes</h2>\n` +
            `<ol>\n${items.join("")}</ol>\n</section>\n`
          );
        },
      },
    ],
  };

  function section(tokens: Token[]): Tokens.Generic | undefined {
    const cited = notesByDocument.get(tokens)?.cited ?? [];
    if (cited.length === 0) return undefined;
    // The notes' content goes in `tokens` so that walking the document reaches the code blocks in them.
    const token = { type: "footnotes", raw: "", tokens: cited.flatMap((definition) => definition.content) };
    sections.set(token, cited);
    return token;
  }

  return { extension, section };
}

// GitHub ends the note's last paragraph with the back links, or puts them after its last block when that is not a
// paragraph. Each further reference gets its own back link, marked with its occurrence.
function item(definition: Definition, number: number, html: string): string {
  const label = escapeHtml(definition.label);
  const backLinks = Array.from({ length: definition.references }, (_, index) => {
    const suffix = index === 0 ? "" : `-${index + 1}`;
    const mark = index === 0 ? "↩" : `↩<sup>${index + 1}</sup>`;
    return (
      `<a href="#fnref-${label}${suffix}" data-footnote-backref ` +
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
