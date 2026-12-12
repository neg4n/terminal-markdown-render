/*
 * Elements and attributes GitHub keeps in raw HTML: the lists of `defaultSchema` from hast-util-sanitize 5.0.2,
 * https://github.com/syntax-tree/hast-util-sanitize (lib/schema.js), written as HTML names. Changed where GitHub's
 * own output differs: `mark` and `video` are kept; `input`, the class values the schema allows for task lists,
 * footnotes and code, and the footnote data attributes are dropped, as GitHub drops them from raw HTML.
 *
 * (The MIT License)
 *
 * Copyright (c) Titus Wormer <tituswormer@gmail.com>
 *
 * Permission is hereby granted, free of charge, to any person obtaining
 * a copy of this software and associated documentation files (the
 * 'Software'), to deal in the Software without restriction, including
 * without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to
 * the following conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 * IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
 * CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
 * TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
 * SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */

export const ALLOWED_ELEMENTS: ReadonlySet<string> = new Set([
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "picture",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "section",
  "source",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "tt",
  "ul",
  "var",
  "video",
]);

const ARIA = ["aria-describedby", "aria-label", "aria-labelledby"];

export const ELEMENT_ATTRIBUTES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries({
    a: [...ARIA, "href"],
    blockquote: ["cite"],
    del: ["cite"],
    div: ["itemscope", "itemtype"],
    dl: ARIA,
    img: [...ARIA, "longdesc", "src"],
    ins: ["cite"],
    ol: ARIA,
    q: ["cite"],
    source: ["srcset"],
    summary: ARIA,
    table: ARIA,
    ul: ARIA,
    video: ["src", "poster", "controls", "muted", "loop", "playsinline"],
  }).map(([element, names]) => [element, new Set(names)]),
);

export const GLOBAL_ATTRIBUTES: ReadonlySet<string> = new Set([
  "abbr",
  "accept",
  "accept-charset",
  "accesskey",
  "action",
  "align",
  "alt",
  "axis",
  "border",
  "cellpadding",
  "cellspacing",
  "char",
  "charoff",
  "charset",
  "checked",
  "clear",
  "colspan",
  "color",
  "cols",
  "compact",
  "coords",
  "datetime",
  "dir",
  "enctype",
  "frame",
  "hspace",
  "headers",
  "height",
  "hreflang",
  "for",
  "id",
  "ismap",
  "itemprop",
  "label",
  "lang",
  "maxlength",
  "media",
  "method",
  "multiple",
  "name",
  "nohref",
  "noshade",
  "nowrap",
  "open",
  "prompt",
  "readonly",
  "rev",
  "rowspan",
  "rows",
  "rules",
  "scope",
  "selected",
  "shape",
  "size",
  "span",
  "start",
  "summary",
  "tabindex",
  "title",
  "usemap",
  "valign",
  "value",
  "width",
]);

// The `name` of an <img> makes the image a property of `document`, named access that wins over the document's own
// properties, such as document.head or document.querySelector, which the page script reads; it is the only allowed
// element whose name does so.
export const DROPPED_GLOBAL_ATTRIBUTES: ReadonlyMap<string, ReadonlySet<string>> = new Map([["img", new Set(["name"])]]);

type UrlsInValue = "one URL" | "a comma-separated list";

export const URL_ATTRIBUTES: ReadonlyMap<string, UrlsInValue> = new Map<string, UrlsInValue>([
  ["href", "one URL"],
  ["src", "one URL"],
  ["cite", "one URL"],
  ["longdesc", "one URL"],
  ["poster", "one URL"],
  ["srcset", "a comma-separated list"],
]);
