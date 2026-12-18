import {
  ALLOWED_ELEMENTS,
  DROPPED_GLOBAL_ATTRIBUTES,
  ELEMENT_ATTRIBUTES,
  GLOBAL_ATTRIBUTES,
  URL_ATTRIBUTES,
} from "./html-allowlist";
import { lazy } from "./lazy";
import { isPageId } from "./page-ids";
import type { RawElements } from "./raw-elements";
import { inPageHref, isDroppedUrl } from "./urls";

export interface RawHtmlPage {
  readonly elements: RawElements;
  claimId(id: string): boolean;
}

type HtmlFilter = (html: string, page: RawHtmlPage) => string;

interface Html {
  filter: HtmlFilter;
  decode(value: string): string;
}

interface Attribute {
  name: string;
  value: string | undefined;
}

interface OpenTag {
  name: string;
  attributes: Attribute[];
}

export async function loadHtmlFilter(): Promise<void> {
  await html.load();
}

export function filterHtml(source: string, page: RawHtmlPage): string {
  return loadedHtml().filter(source, page);
}

const ESCAPE_OR_REFERENCE = /\\([!-/:-@[-`{-~])|&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{0,31});/g;

export function decodeInfoString(text: string): string {
  const decode = text.includes("&") ? loadedHtml().decode : undefined;
  return text.replace(ESCAPE_OR_REFERENCE, (match: string, escaped: string | undefined) =>
    escaped ?? decode?.(match) ?? match,
  );
}

function loadedHtml(): Html {
  const loaded = html.loaded();
  if (!loaded) throw new Error("the HTML filter was used before it was loaded");
  return loaded;
}

const html = lazy<Html>(async () => {
  const { Tokenizer, QuoteType } = await import("htmlparser2");
  const decodedAsAttributeValue = (value: string): string => {
    const source = `<a x="${value.replace(/"/g, "&quot;")}">`;
    let decoded = "";
    const ignore = (): void => {};
    const tokenizer = new Tokenizer(
      { decodeEntities: true },
      {
        onattribdata(start, end) {
          decoded += source.slice(start, end);
        },
        onattribentity(codepoint) {
          decoded += String.fromCodePoint(codepoint);
        },
        onattribend: ignore,
        onattribname: ignore,
        oncdata: ignore,
        onclosetag: ignore,
        oncomment: ignore,
        ondeclaration: ignore,
        onend: ignore,
        onopentagend: ignore,
        onopentagname: ignore,
        onprocessinginstruction: ignore,
        onselfclosingtag: ignore,
        ontext: ignore,
        ontextentity: ignore,
      },
    );
    tokenizer.write(source);
    tokenizer.end();
    return decoded;
  };
  const filter: HtmlFilter = (html, page) => {
    let out = "";
    let consumed = 0;
    let unterminated = false;
    let tag: OpenTag | undefined;
    let attribute: { name: string; value: string } | undefined;
    const name = (start: number, end: number): string => html.slice(start, end).toLowerCase();
    const openTagEnd = (end: number): void => {
      if (tag && ALLOWED_ELEMENTS.has(tag.name)) {
        page.elements.start(tag.name);
        out += openTagHtml(tag, decodedAsAttributeValue, page);
      }
      tag = undefined;
      consumed = end + 1;
    };
    const skip = (_start: number, end: number): void => {
      consumed = end + 1;
    };
    const tokenizer = new Tokenizer(
      { decodeEntities: false },
      {
        ontext(start, end) {
          if (unterminated) return;
          out += escapeOpeningBrackets(html.slice(start, end));
          consumed = end;
        },
        ontextentity() {},
        onopentagname(start, end) {
          tag = { name: name(start, end), attributes: [] };
        },
        onattribname(start, end) {
          attribute = { name: name(start, end), value: "" };
        },
        onattribdata(start, end) {
          if (attribute) attribute.value += html.slice(start, end);
        },
        onattribentity() {},
        onattribend(quote) {
          if (tag && attribute) {
            tag.attributes.push({ name: attribute.name, value: quote === QuoteType.NoValue ? undefined : attribute.value });
          }
          attribute = undefined;
        },
        onopentagend: openTagEnd,
        onselfclosingtag: openTagEnd,
        onclosetag(start, end) {
          // The tokenizer reports a closing tag once its name ends and skips to the `>` without reporting it. Without
          // a `>` the tag and everything after it, which the tokenizer would report as text, are the rest.
          const close = html.indexOf(">", end);
          if (close < 0) {
            unterminated = true;
            return;
          }
          const tagName = name(start, end);
          if (ALLOWED_ELEMENTS.has(tagName)) {
            page.elements.end(tagName);
            out += `</${tagName}>`;
          }
          consumed = close + 1;
        },
        oncomment: skip,
        ondeclaration: skip,
        onprocessinginstruction: skip,
        oncdata: skip,
        onend() {},
      },
    );
    tokenizer.write(html);
    tokenizer.end();
    return out + escapeOpeningBrackets(html.slice(consumed));
  };
  return { filter, decode: decodedAsAttributeValue };
});

function openTagHtml({ name, attributes }: OpenTag, decode: (value: string) => string, page: RawHtmlPage): string {
  const seen = new Set<string>();
  let html = `<${name}`;
  for (const attribute of attributes) {
    if (seen.has(attribute.name)) continue;
    seen.add(attribute.name);
    if (isAllowed(name, attribute, decode) && isFreeId(attribute, decode, page)) html += attributeHtml(attribute);
  }
  return `${html}>`;
}

function isAllowed(element: string, { name, value }: Attribute, decode: (value: string) => string): boolean {
  if (!GLOBAL_ATTRIBUTES.has(name) && !ELEMENT_ATTRIBUTES.get(element)?.has(name)) return false;
  if (DROPPED_GLOBAL_ATTRIBUTES.get(element)?.has(name)) return false;
  if (value === undefined) return true;
  if ((name === "id" || name === "name") && isPageId(decode(value))) return false;
  return !urlsIn(name, value).some((url) => isDroppedUrl(url));
}

function isFreeId({ name, value }: Attribute, decode: (value: string) => string, page: RawHtmlPage): boolean {
  if (name !== "id" || value === undefined) return true;
  const id = decode(value);
  return id === "" || page.claimId(id);
}

function urlsIn(attribute: string, value: string): string[] {
  switch (URL_ATTRIBUTES.get(attribute)) {
    case undefined:
      return [];
    case "one URL":
      return [value];
    case "a comma-separated list":
      return value.split(",").map((candidate) => candidate.trim());
  }
}

function attributeHtml({ name, value }: Attribute): string {
  if (value === undefined) return ` ${name}`;
  const written = name === "href" ? inPageHref(value) : value;
  return ` ${name}="${written.replace(/"/g, "&quot;")}"`;
}

function escapeOpeningBrackets(text: string): string {
  return text.replace(/</g, "&lt;");
}
