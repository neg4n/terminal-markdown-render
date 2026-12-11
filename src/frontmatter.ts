import type { MarkedExtension, Token, Tokens } from "marked";
import { isAlias, isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";

import { escapeHtml } from "./html";

export interface Frontmatter {
  extension: MarkedExtension;
  // Splits a document that starts with front matter into the token that shows it and the Markdown after it.
  split(source: string): { token: Token | undefined; body: string };
}

const FRONTMATTER = /^---[ \t]*\n((?:[^\n]*\n)*?)---[ \t]*(?:\n|$)/;

// A document that starts with `---`, YAML and `---` shows the YAML as a table, as GitHub shows a file's front
// matter: a header row of keys and a row of values, with mappings and lists inside as tables of their own. YAML that
// does not parse, or is not a mapping, shows as a yaml code block. Either way the block is one top-level token whose
// raw is its source lines, so the line markers after it stay right.
export function frontmatter(): Frontmatter {
  const tables = new WeakMap<Tokens.Generic, YAMLMap>();
  const extension: MarkedExtension = {
    extensions: [
      {
        name: "frontmatter",
        renderer(token) {
          const table = tables.get(token);
          return table ? `${mapTable(table)}\n` : false;
        },
      },
    ],
  };

  function split(source: string): { token: Token | undefined; body: string } {
    const match = FRONTMATTER.exec(source);
    const yaml = match?.[1];
    if (!match || yaml === undefined) return { token: undefined, body: source };
    const body = source.slice(match[0].length);
    const document = parseDocument(yaml);
    // Empty front matter shows nothing. A space token still counts its lines for the line markers.
    if (document.errors.length === 0 && document.contents === null) {
      const space: Tokens.Space = { type: "space", raw: match[0] };
      return { token: space, body };
    }
    if (document.errors.length > 0 || !isMap(document.contents)) {
      const code: Tokens.Code = { type: "code", raw: match[0], lang: "yaml", text: yaml.replace(/\n$/, "") };
      return { token: code, body };
    }
    const token = { type: "frontmatter", raw: match[0] };
    tables.set(token, document.contents);
    return { token, body };
  }

  return { extension, split };
}

function mapTable(map: YAMLMap): string {
  const keys = map.items.map(({ key }) => `<th>${escapeHtml(text(key))}</th>`).join("");
  const values = map.items.map(({ value }) => `<td>${cell(value)}</td>`).join("");
  return `<table><thead><tr>${keys}</tr></thead><tbody><tr>${values}</tr></tbody></table>`;
}

function cell(node: unknown): string {
  if (isMap(node)) return mapTable(node);
  if (isSeq(node)) {
    const items = node.items.map((item) => `<td>${cell(item)}</td>`).join("");
    return `<table><tbody><tr>${items}</tr></tbody></table>`;
  }
  return `<div>${escapeHtml(text(node))}</div>`;
}

// A scalar as written, so `1.10` stays `1.10`, an empty value as nothing, and an alias as written.
function text(node: unknown): string {
  if (isScalar(node)) return node.value === null ? "" : (node.source ?? String(node.value));
  if (isAlias(node)) return `*${node.source}`;
  return node === null || node === undefined ? "" : String(node);
}
