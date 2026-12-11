import type { MarkedExtension, Token, Tokens } from "marked";
import type { YAMLMap } from "yaml";

import { escapeHtml } from "./html";
import { lazy } from "./lazy";

type Yaml = typeof import("yaml");

const yamlModule = lazy<Yaml>(() => import("yaml"));

export interface Frontmatter {
  extension: MarkedExtension;
  // Splits a document that starts with front matter into the token that shows it and the Markdown after it.
  // Loads the YAML parser the first time a document has front matter.
  split(source: string): Promise<{ token: Token | undefined; body: string }>;
}

const FRONTMATTER = /^---[ \t]*\n((?:[^\n]*\n)*?)---[ \t]*(?:\n|$)/;

// The yaml package's parse time grows with the square of the input: 195 KB of aliases took 13.5 seconds. Longer
// front matter is not parsed.
const MAX_PARSED_LENGTH = 16_000;

// A document that starts with `---`, YAML and `---` shows the YAML as a table, as GitHub shows a file's front
// matter: a header row of keys and a row of values, with mappings and lists inside as tables of their own. YAML that
// does not parse, is not a mapping, or is over MAX_PARSED_LENGTH characters shows as a yaml code block. Either way the block is one top-level token whose
// raw is its source lines, so the line markers after it stay right.
export function frontmatter(): Frontmatter {
  // The table of each front matter token.
  const tables = new WeakMap<Tokens.Generic, string>();
  const extension: MarkedExtension = {
    extensions: [
      {
        name: "frontmatter",
        renderer(token) {
          const table = tables.get(token);
          return table === undefined ? false : `${table}\n`;
        },
      },
    ],
  };

  async function split(source: string): Promise<{ token: Token | undefined; body: string }> {
    const match = FRONTMATTER.exec(source);
    const text = match?.[1];
    if (!match || text === undefined) return { token: undefined, body: source };
    const body = source.slice(match[0].length);
    const code: Tokens.Code = { type: "code", raw: match[0], lang: "yaml", text: text.replace(/\n$/, "") };
    if (text.length > MAX_PARSED_LENGTH) return { token: code, body };
    const yaml = await yamlModule.load();
    const document = yaml.parseDocument(text);
    // Empty front matter shows nothing. A space token still counts its lines for the line markers.
    if (document.errors.length === 0 && document.contents === null) {
      const space: Tokens.Space = { type: "space", raw: match[0] };
      return { token: space, body };
    }
    if (document.errors.length > 0 || !yaml.isMap(document.contents)) return { token: code, body };
    const token = { type: "frontmatter", raw: match[0] };
    tables.set(token, mapTable(yaml, document.contents));
    return { token, body };
  }

  return { extension, split };
}

function mapTable(yaml: Yaml, map: YAMLMap): string {
  const keys = map.items.map(({ key }) => `<th>${escapeHtml(text(yaml, key))}</th>`).join("");
  const values = map.items.map(({ value }) => `<td>${cell(yaml, value)}</td>`).join("");
  return `<table><thead><tr>${keys}</tr></thead><tbody><tr>${values}</tr></tbody></table>`;
}

function cell(yaml: Yaml, node: unknown): string {
  if (yaml.isMap(node)) return mapTable(yaml, node);
  if (yaml.isSeq(node)) {
    const items = node.items.map((item) => `<td>${cell(yaml, item)}</td>`).join("");
    return `<table><tbody><tr>${items}</tr></tbody></table>`;
  }
  return `<div>${escapeHtml(text(yaml, node))}</div>`;
}

// A scalar as written, so `1.10` stays `1.10`, an empty value as nothing, and an alias as written.
function text(yaml: Yaml, node: unknown): string {
  if (yaml.isScalar(node)) return node.value === null ? "" : (node.source ?? String(node.value));
  if (yaml.isAlias(node)) return `*${node.source}`;
  return node === null || node === undefined ? "" : String(node);
}
