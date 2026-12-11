import { ALLOWED_ELEMENTS, ELEMENT_ATTRIBUTES, GLOBAL_ATTRIBUTES, URL_ATTRIBUTES } from "./html-allowlist";
import { lazy } from "./lazy";
import { PAGE_ID_PREFIX } from "./outline";
import type { RawElements } from "./raw-elements";
import { inPageHref, isDroppedUrl } from "./urls";

type HtmlFilter = (html: string, elements: RawElements) => string;

interface Html {
  filter: HtmlFilter;
  // The value a browser reads from an attribute value as written.
  decode(value: string): string;
}

interface Attribute {
  name: string;
  // Undefined for an attribute written without a value.
  value: string | undefined;
}

interface OpenTag {
  name: string;
  attributes: Attribute[];
}

// Loads the filter when the text holds a `<`, which all raw HTML starts with.
export async function loadHtmlFilterFor(text: string): Promise<void> {
  if (text.includes("<")) await loadHtmlFilter();
}

export async function loadHtmlFilter(): Promise<void> {
  await html.load();
}

// Raw HTML as GitHub keeps it, its tags counted in `elements`. A document with raw HTML has a `<`,
// so loadHtmlFilterFor loaded the filter for it.
export function filterHtml(source: string, elements: RawElements): string {
  return loadedHtml().filter(source, elements);
}

// CommonMark's backslash escapes, a backslash before ASCII punctuation, and its character references, a name or a
// decimal or hexadecimal number between `&` and `;`. One pass, so an escaped `&` starts no reference.
const ESCAPE_OR_REFERENCE = /\\([!-/:-@[-`{-~])|&(?:#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{0,31});/g;

// The text with its backslash escapes and character references decoded, as CommonMark decodes a code fence's info
// string. The filter is loaded when the text has a `&`.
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

// htmlparser2 is an ES module and this build is CommonJS, so it loads through import(), which tsc keeps as it is.
const html = lazy<Html>(async () => {
  const { Tokenizer, QuoteType } = await import("htmlparser2");
  // The value a browser reads from an attribute: its character references decoded as in a quoted attribute value.
  const decodeAttribute = (value: string): string => {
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
  const filter: HtmlFilter = (html, elements) => {
    let out = "";
    // Where the source not yet written out starts.
    let consumed = 0;
    let unterminated = false;
    let tag: OpenTag | undefined;
    let attribute: { name: string; value: string } | undefined;
    const name = (start: number, end: number): string => html.slice(start, end).toLowerCase();
    const openTagEnd = (end: number): void => {
      if (tag && ALLOWED_ELEMENTS.has(tag.name)) {
        elements.start(tag.name);
        out += openTagHtml(tag, decodeAttribute);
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
            elements.end(tagName);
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
    // A tag left open at the end is shown as text, so it cannot take in the markup that follows this token.
    return out + escapeOpeningBrackets(html.slice(consumed));
  };
  return { filter, decode: decodeAttribute };
});

// The first of each attribute counts, as in a browser. The names are lower case.
function openTagHtml({ name, attributes }: OpenTag, decode: (value: string) => string): string {
  const seen = new Set<string>();
  let html = `<${name}`;
  for (const attribute of attributes) {
    if (seen.has(attribute.name)) continue;
    seen.add(attribute.name);
    if (isAllowed(name, attribute, decode)) html += attributeHtml(attribute);
  }
  return `${html}>`;
}

// An id or name is compared as the browser decodes it, so a character reference cannot spell a page's own id.
function isAllowed(element: string, { name, value }: Attribute, decode: (value: string) => string): boolean {
  if (!GLOBAL_ATTRIBUTES.has(name) && !ELEMENT_ATTRIBUTES.get(element)?.has(name)) return false;
  if (value === undefined) return true;
  if ((name === "id" || name === "name") && decode(value).startsWith(PAGE_ID_PREFIX)) return false;
  if (URL_ATTRIBUTES.has(name)) return !isDroppedUrl(value);
  if (name === "srcset") return !value.split(",").some((candidate) => isDroppedUrl(candidate.trim()));
  return true;
}

// The value stays as written, character references included, so the browser reads it as it would have. A link to
// `#user-content-name` points at `#name`, as a Markdown link does.
function attributeHtml({ name, value }: Attribute): string {
  if (value === undefined) return ` ${name}`;
  const written = name === "href" ? inPageHref(value) : value;
  return ` ${name}="${written.replace(/"/g, "&quot;")}"`;
}

// A `<` left in text could start a tag together with text that follows a dropped tag.
function escapeOpeningBrackets(text: string): string {
  return text.replace(/</g, "&lt;");
}
