const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parse } = require("parse5");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter, renderBody } = require("./renderer");

const render = createRenderer({ highlight: fakeHighlighter().highlight });

function elementChildren(node) {
  return (node.childNodes ?? []).filter((child) => child.tagName !== undefined);
}

function attribute(node, name) {
  return node.attrs?.find((attr) => attr.name === name)?.value;
}

function find(node, test) {
  if (test(node)) return node;
  for (const child of node.childNodes ?? []) {
    const found = find(child, test);
    if (found) return found;
  }
  for (const child of node.content?.childNodes ?? []) {
    const found = find(child, test);
    if (found) return found;
  }
  return undefined;
}

function lineMarkers(node, found = []) {
  for (const child of node.childNodes ?? []) {
    const line = child.nodeName === "#comment" ? /^line:(\d+)$/.exec(child.data) : null;
    if (line) found.push({ line: Number(line[1]), node: child });
    lineMarkers(child, found);
  }
  return found;
}

// Checks the page as a browser builds it: <body> holds the icon sprite, <main>, and the outline's button and menu,
// and nothing else; every line marker is a direct child of <main>, in increasing order. The exception: a raw
// element opened in a top-level HTML block and not closed there stays open over the blocks after it, up to its end
// tag or the end of the document, and the markers between are inside it. `exempt` says whether a marker is one of
// those.
function assertPageShape(page, exempt, context) {
  const html = elementChildren(parse(page)).find((node) => node.tagName === "html");
  const body = elementChildren(html).find((node) => node.tagName === "body");
  const children = elementChildren(body);
  const main = children.find((node) => node.tagName === "main");
  assert.ok(main, `${context}: <main> is not a child of <body>`);
  for (const child of children) {
    const own =
      child === main ||
      (child.tagName === "svg" && attribute(child, "aria-hidden") === "true") ||
      (child.tagName === "button" && attribute(child, "class") === "outline-toggle") ||
      (child.tagName === "nav" && attribute(child, "id") === "tmr.outline");
    assert.ok(own, `${context}: <${child.tagName}> from the document is a child of <body>`);
  }
  for (const text of (body.childNodes ?? []).filter((node) => node.nodeName === "#text")) {
    assert.match(text.value, /^\s*$/, `${context}: text from the document is a child of <body>`);
  }
  if (page.includes('id="tmr.outline"')) {
    const nav = find(html, (node) => node.tagName === "nav" && attribute(node, "id") === "tmr.outline");
    const button = find(html, (node) => node.tagName === "button" && attribute(node, "class") === "outline-toggle");
    assert.equal(nav?.parentNode, body, `${context}: the outline is not a child of <body>`);
    assert.equal(button?.parentNode, body, `${context}: the outline button is not a child of <body>`);
  }
  let previous = 0;
  for (const marker of lineMarkers(main)) {
    if (marker.node.parentNode !== main) {
      assert.ok(exempt(marker), `${context}: the marker of line ${marker.line} is not a child of <main>`);
      continue;
    }
    assert.ok(marker.line > previous, `${context}: the marker of line ${marker.line} comes after line ${previous}`);
    previous = marker.line;
  }
  return lineMarkers(main)
    .filter((marker) => marker.node.parentNode === main)
    .map((marker) => marker.line);
}

const none = () => false;

test("an unclosed table in a heading ends with the heading, and the outline stays outside it", async () => {
  const page = await render("# w\n# <table>t\n", "t", colors);
  assert.deepEqual(assertPageShape(page, none, "table"), [1, 2, 3]);
});

test("an unclosed <b> in a heading does not wrap the rest of the page", async () => {
  const page = await render("# a<b>\n# w\n", "t", colors);
  assert.deepEqual(assertPageShape(page, none, "b"), [1, 2, 3]);
});

test("a lone <span> line is closed before the closing line marker", async () => {
  const page = await render("<span>\n", "t", colors);
  assert.deepEqual(assertPageShape(page, none, "span"), [1, 2]);
});

test("the markers after an unclosed top-level table are inside it, and the closing marker is not", async () => {
  const page = await render("<table>\n\n<div>\n", "t", colors);
  // Line 3 is between the open <table> of line 1 and the end of the document.
  assert.deepEqual(assertPageShape(page, ({ line }) => line === 3, "table and div"), [1, 4]);
});

test("well-formed raw HTML is written as before", async () => {
  const cases = [
    [
      "<details><summary>x</summary>\n\nSome *text*.\n\n- a\n- b\n\n</details>\n",
      "<!--line:1--><details><summary>x</summary><!--line:3--><p>Some <em>text</em>.</p>\n<!--line:5--><ul>\n" +
        "<li>a</li>\n<li>b</li>\n</ul>\n<!--line:8--></details>\n<!--line:9-->",
    ],
    [
      '<p align="center"><img src="a.png"></p>\n',
      '<!--line:1--><p align="center"><img src="a.png"></p>\n<!--line:2-->',
    ],
    [
      "<table>\n<thead><tr><th>a</th></tr></thead>\n<tbody><tr><td>b</td></tr></tbody>\n</table>\n",
      "<!--line:1--><table>\n<thead><tr><th>a</th></tr></thead>\n<tbody><tr><td>b</td></tr></tbody>\n</table>\n" +
        "<!--line:5-->",
    ],
    ["Some <b>bold</b> text.\n", "<!--line:1--><p>Some <b>bold</b> text.</p>\n<!--line:2-->"],
    ["<ul><li>a<li>b</ul>\n", "<!--line:1--><ul><li>a<li>b</ul>\n<!--line:2-->"],
    ["<p>a<p>b\n", "<!--line:1--><p>a<p>b\n<!--line:2-->"],
  ];
  for (const [source, expected] of cases) assert.equal(await renderBody(source), expected, source);
});

test("an end tag closes the elements opened after it, and one that matches nothing is dropped", async () => {
  assert.equal(await renderBody("a <b><i>x</b>y</i>\n"), "<!--line:1--><p>a <b><i>x</i></b>y</p>\n<!--line:2-->");
  assert.equal(await renderBody("a </p> b </br>\n"), "<!--line:1--><p>a  b </p>\n<!--line:2-->");
});

test("an end tag in a later block does not close an element opened inside a paragraph", async () => {
  const body = await renderBody("a <span>b\n\n</span>\n");
  assert.equal(body, "<!--line:1--><p>a <span>b</span></p>\n<!--line:3-->\n<!--line:4-->");
});

test("a table part outside a raw table is dropped, so a Markdown table keeps its cells", async () => {
  const body = await renderBody("| a | b |\n|---|---|\n| <td>x</td> | <tr>y |\n");
  assert.match(body, /<td>x<\/td>\n<td>y<\/td>/);
});

// A small seeded generator, so a failure names a case that can be run again.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  "a", "b", "i", "em", "strong", "span", "code", "kbd", "del", "ins", "q", "s", "sub", "sup", "mark", "div", "p",
  "section", "details", "summary", "blockquote", "pre", "h1", "h2", "h6", "ul", "ol", "li", "dl", "dt", "dd",
  "table", "thead", "tbody", "tfoot", "tr", "td", "th", "ruby", "rp", "rt", "picture", "video", "img", "br", "hr",
  "source", "form", "button", "select", "option", "nav", "main", "template", "font", "nobr",
];

// Start tags, end tags and words, with no character that would end the Markdown around them.
function soup(next, length, title) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const attributes = title ? ' title="raw-top"' : "";
  let html = "";
  for (let index = 0; index < length; index++) {
    const roll = next();
    if (roll < 0.45) html += `<${pick(NAMES)}${attributes}>`;
    else if (roll < 0.8) html += `</${pick(NAMES)}>`;
    else html += pick(["x", " y ", "z"]);
  }
  return html;
}

function document(next) {
  const blocks = ["# Start", "## Next"];
  const count = 2 + Math.floor(next() * 6);
  for (let index = 0; index < count; index++) {
    const inline = soup(next, 1 + Math.floor(next() * 8), false);
    const kind = Math.floor(next() * 9);
    if (kind === 0) blocks.push(`## Heading ${inline}`);
    else if (kind === 1) blocks.push(`Some ${inline} text`);
    else if (kind === 2) blocks.push(`- item ${inline}\n- next`);
    else if (kind === 3) blocks.push(`> quoted ${inline}`);
    else if (kind === 4) blocks.push(`| a | b |\n|---|---|\n| ${inline} | c |`);
    else if (kind === 5) blocks.push(`See [the ${inline} link](x.md) and **strong ${inline}**`);
    else if (kind === 6) blocks.push(`- item\n\n  <div>${inline}`);
    else blocks.push(`<div title="raw-top">${soup(next, 1 + Math.floor(next() * 10), true)}`);
  }
  return blocks.join("\n\n") + "\n";
}

// A marker inside an element written by a top-level HTML block is one the exception allows.
function insideTopLevelElement({ node }) {
  for (let parent = node.parentNode; parent && parent.tagName !== "main"; parent = parent.parentNode) {
    if (attribute(parent, "title") === "raw-top") return true;
  }
  return false;
}

test("random tag soups in every kind of block stay inside <main> and keep the line markers in place", async () => {
  for (let seed = 1; seed <= 400; seed++) {
    const source = document(random(seed));
    const page = await render(source, "t", colors);
    assertPageShape(page, insideTopLevelElement, `seed ${seed}: ${JSON.stringify(source)}`);
  }
});
