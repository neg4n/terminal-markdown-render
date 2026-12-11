// The raw HTML elements a document has open, so that each is closed where the Markdown that holds it ends: the
// browser would otherwise keep an unclosed <table> or <b> open past </main> and around the page's own controls.
//
// A scope is everything one call of marked's parser writes: a paragraph's, heading's, table cell's, emphasis's or
// link's content, or a list item's, a blockquote's or the document's blocks. An element opened in a scope is
// closed at the latest where the scope ends, and an end tag only closes what its own scope opened. The start tags
// that make the HTML parser close an element on its own (a new <li> closes the open one, a <div> closes a <p>, a
// <td> closes the open cell, ...) are followed here too, so that no end tag is written for an element the browser
// has already closed: a stray </p> makes the browser add an empty paragraph.

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

// The elements whose end tag the HTML parser writes on its own ("generate implied end tags").
const IMPLIED = new Set(["dd", "dt", "li", "optgroup", "option", "p", "rb", "rp", "rt", "rtc"]);

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

const TABLE_PARTS = new Set(["tbody", "thead", "tfoot", "tr", "td", "th"]);

// End tags that close the IMPLIED elements above the element they close.
const CLOSES_IMPLIED = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "fieldset",
  "figcaption", "figure", "footer", "header", "hgroup", "listing", "main", "menu", "nav", "ol", "pre", "search",
  "section", "summary", "ul", "li", "dd", "dt", "p", "table", ...HEADINGS, ...TABLE_PARTS,
]);

// Start tags that close an open <p>.
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl", "fieldset",
  "figcaption", "figure", "footer", "header", "hgroup", "main", "menu", "nav", "ol", "p", "search", "section",
  "summary", "ul", "pre", "listing", "form", "li", "dd", "dt", "plaintext", "table", "hr", "xmp", ...HEADINGS,
]);

// The elements that end the button scope a <p> is looked for in.
const BUTTON_SCOPE = new Set(["applet", "button", "caption", "html", "marquee", "object", "table", "td", "template", "th"]);

// The special elements a new <li>, <dd> or <dt> stops looking past, except address, div and p.
const SPECIAL = new Set([
  "applet", "area", "article", "aside", "base", "basefont", "bgsound", "blockquote", "body", "br", "button", "caption",
  "center", "col", "colgroup", "dd", "details", "dir", "dl", "dt", "embed", "fieldset", "figcaption", "figure",
  "footer", "form", "frame", "frameset", "head", "header", "hgroup", "hr", "html", "iframe", "img", "input", "keygen",
  "li", "link", "listing", "main", "marquee", "menu", "meta", "nav", "noembed", "noframes", "noscript", "object", "ol",
  "param", "plaintext", "pre", "script", "search", "section", "select", "source", "style", "summary", "table",
  "tbody", "td", "template", "textarea", "tfoot", "th", "thead", "title", "tr", "track", "ul", "wbr", "xmp",
  ...HEADINGS,
]);

// Where each table part goes: the nearest of these open elements, which the browser closes everything above.
const TABLE_CONTEXT: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["td", new Set(["tr", "tbody", "thead", "tfoot", "table"])],
  ["th", new Set(["tr", "tbody", "thead", "tfoot", "table"])],
  ["tr", new Set(["tbody", "thead", "tfoot", "table"])],
  ["tbody", new Set(["table"])],
  ["thead", new Set(["table"])],
  ["tfoot", new Set(["table"])],
]);

type Implies = (element: string) => boolean;

// What the end of a scope closes on its own: the end tag of every container a scope can be in, a paragraph,
// heading, cell, list item, quote or <main>, closes an open <p>; and a <p> left open in a link or emphasis is
// closed by the end of the block around them. Every other element gets its end tag.
const SCOPE_END: Implies = (element) => element === "p";

export class RawElements {
  readonly #scopes: string[][] = [];

  // Writes `write` as a scope and adds the end tags of the elements it left open.
  scope(write: () => string): string {
    const open: string[] = [];
    this.#scopes.push(open);
    try {
      const html = write();
      return html + close(open, 0, SCOPE_END);
    } finally {
      this.#scopes.pop();
    }
  }

  // What goes before an allowed start tag: the end tags of the elements it closes. Null when the tag is dropped:
  // a table part with no table open in this scope, which the browser ignores or would use to break the table of
  // the Markdown around it.
  start(name: string): string | null {
    const open = this.#current();
    const context = TABLE_CONTEXT.get(name);
    if (context) {
      const at = open.findLastIndex((element) => context.has(element));
      if (at < 0) return null;
      const html = close(open, at + 1, (element) => TABLE_PARTS.has(element) || IMPLIED.has(element));
      open.push(name);
      return html;
    }
    let html = "";
    if (name === "table" && tableMode(open)) {
      // A table cannot hold a table outside a cell: the open one ends first.
      const ends: Implies = (element) => element === "table" || TABLE_PARTS.has(element) || IMPLIED.has(element);
      html += close(open, open.lastIndexOf("table"), ends);
    } else if (name === "li") {
      html += closeListItem(open, new Set(["li"]));
    } else if (name === "dd" || name === "dt") {
      html += closeListItem(open, new Set(["dd", "dt"]));
    } else if (name === "rp" || name === "rt") {
      let from = open.length;
      while (from > 0 && IMPLIED.has(open[from - 1] ?? "")) from -= 1;
      if (inScope(open, "ruby", BUTTON_SCOPE)) html += close(open, from, () => false);
    } else if (name === "a") {
      // A link cannot hold a link: the open one ends first.
      const at = open.findLastIndex((element) => element === "a" || element === "td" || element === "th");
      if (at >= 0 && open[at] === "a") html += close(open, at, () => false);
    }
    if (CLOSES_P.has(name) && inScope(open, "p", BUTTON_SCOPE)) {
      html += close(open, open.lastIndexOf("p"), (element) => IMPLIED.has(element));
    }
    // A heading cannot hold a heading. The end tag is written, not left to the browser, because a link or emphasis
    // of the Markdown around may be the browser's current node instead.
    if (HEADINGS.has(name) && HEADINGS.has(open.at(-1) ?? "")) html += close(open, open.length - 1, () => false);
    if (!VOID.has(name)) open.push(name);
    return html;
  }

  // What an allowed end tag writes: when this scope has the element open, the end tags of the elements opened in
  // it and its own; otherwise nothing.
  end(name: string): string {
    const open = this.#current();
    const at = open.lastIndexOf(name);
    if (at < 0) return "";
    const html = close(open, at + 1, (element) => closesImplied(name, element)) + `</${name}>`;
    open.length = at;
    return html;
  }

  #current(): string[] {
    const open = this.#scopes.at(-1);
    if (!open) throw new Error("raw HTML was written outside a scope");
    return open;
  }
}

// Closes open[from..], innermost first, and gives the end tags that takes. An element gets no end tag when the end
// tag written after it closes it on its own; `implies` says which ones the end tag or start tag after the last of
// them does.
function close(open: string[], from: number, implies: Implies): string {
  const written: string[] = [];
  let after = implies;
  for (let index = from; index < open.length; index++) {
    const element = open[index];
    if (element === undefined || after(element)) continue;
    written.push(`</${element}>`);
    after = (above) => closesImplied(element, above);
  }
  open.length = Math.min(open.length, from);
  return written.reverse().join("");
}

function closesImplied(end: string, element: string): boolean {
  if (TABLE_PARTS.has(end) || end === "table") return TABLE_PARTS.has(element) || IMPLIED.has(element);
  return CLOSES_IMPLIED.has(end) && IMPLIED.has(element) && element !== end;
}

// A new <li> closes the open <li> (and <dd> or <dt> the open <dd> or <dt>) unless a special element other than
// address, div and p is open inside it.
function closeListItem(open: string[], items: ReadonlySet<string>): string {
  for (let index = open.length - 1; index >= 0; index--) {
    const element = open[index] ?? "";
    if (items.has(element)) return close(open, index, (above) => IMPLIED.has(above));
    if (SPECIAL.has(element) && element !== "address" && element !== "div" && element !== "p") return "";
  }
  return "";
}

// Whether the browser is in a table outside a cell: the nearest open table element is not a cell.
function tableMode(open: readonly string[]): boolean {
  const at = open.findLastIndex((element) => element === "table" || TABLE_PARTS.has(element));
  const element = open[at];
  return element !== undefined && element !== "td" && element !== "th";
}

function inScope(open: readonly string[], name: string, limits: ReadonlySet<string>): boolean {
  for (let index = open.length - 1; index >= 0; index--) {
    const element = open[index] ?? "";
    if (element === name) return true;
    if (limits.has(element)) return false;
  }
  return false;
}
