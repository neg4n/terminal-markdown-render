const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parse, serialize } = require("parse5");

const { ALLOWED_ELEMENTS } = require("../dist/html-allowlist.js");
const { NestingTooDeep } = require("../dist/nesting.js");
const { createRenderer } = require("../dist/render.js");
const settling = require("../dist/settle.js");
const { colors, fakeHighlighter, renderBody } = require("./renderer");

const render = createRenderer({ highlight: fakeHighlighter().highlight });

// Renders with the settling step watched: `settled` says whether the page went through it.
async function renderWatched(source) {
  const settle = settling.settle;
  let settled = false;
  settling.settle = (html) => {
    settled = true;
    return settle(html);
  };
  try {
    return { page: await render(source, "t", colors), settled };
  } finally {
    settling.settle = settle;
  }
}

// The page with its raw HTML written out as the filter let it through, as it was before raw HTML was settled.
async function renderAsWritten(source) {
  const settle = settling.settle;
  settling.settle = async (html) => html;
  try {
    return await render(source, "t", colors);
  } finally {
    settling.settle = settle;
  }
}

function elementChildren(node) {
  return (node.childNodes ?? []).filter((child) => child.tagName !== undefined);
}

function attribute(node, name) {
  return node.attrs?.find((attr) => attr.name === name)?.value;
}

function walk(node, visit) {
  visit(node);
  for (const child of node.childNodes ?? []) walk(child, visit);
  for (const child of node.content?.childNodes ?? []) walk(child, visit);
}

function bodyOf(page) {
  const document = parse(page, { sourceCodeLocationInfo: true });
  const html = elementChildren(document).find((node) => node.tagName === "html");
  return elementChildren(html).find((node) => node.tagName === "body");
}

// Checks the page as a browser builds it: <body> holds the icon sprite, then <main>, closed by its own end tag, then
// the outline's button and menu, and nothing else; the footnotes section and the closing line marker are children
// of <main>.
function assertPageShape(page, context) {
  const body = bodyOf(page);
  const children = elementChildren(body);
  const main = children.find((node) => node.tagName === "main");
  assert.ok(main, `${context}: <main> is not a child of <body>`);
  assert.ok(main.sourceCodeLocation?.endTag, `${context}: <main> is not closed by its own end tag`);
  for (const child of children) {
    const own =
      child === main ||
      (child.tagName === "svg" && attribute(child, "aria-hidden") === "true" && children.indexOf(child) === 0) ||
      (child.tagName === "button" && attribute(child, "class") === "outline-toggle") ||
      (child.tagName === "nav" && attribute(child, "id") === "tmr.outline");
    assert.ok(own, `${context}: <${child.tagName}> from the document is a child of <body>`);
  }
  for (const text of (body.childNodes ?? []).filter((node) => node.nodeName === "#text")) {
    assert.match(text.value, /^\s*$/, `${context}: text from the document is a child of <body>`);
  }
  if (page.includes('id="tmr.outline"')) {
    assert.ok(children.some((node) => node.tagName === "nav"), `${context}: the outline is not a child of <body>`);
    assert.ok(children.some((node) => node.tagName === "button"), `${context}: the outline button is not a child of <body>`);
  }
  const markers = [];
  let footnotes = 0;
  walk(main, (node) => {
    if (node.nodeName === "#comment" && /^line:\d+$/.test(node.data)) markers.push(node);
    if (node.tagName === "section" && attribute(node, "class") === "footnotes") {
      footnotes += 1;
      assert.ok(node.parentNode === main, `${context}: the footnotes section is not a child of <main>`);
    }
  });
  if (page.includes("data-footnotes")) assert.equal(footnotes, 1, `${context}: the footnotes section is missing`);
  assert.ok(markers.at(-1)?.parentNode === main, `${context}: the closing line marker is not a child of <main>`);
}

// The <body> a browser builds from a page.
function tree(page) {
  return serialize(bodyOf(page));
}

test("raw HTML that a later block closes is settled as the browser reads it as written", async () => {
  const cases = [
    "<details><summary>More</summary>\n\nHidden text.</details>\n\nAFTER\n",
    '<div align="center">\n\n**Centered**</div>\n\nAFTER\n',
    "<blockquote>\n\nquoted</blockquote>\n\nAFTER\n",
    '<a href="https://example.com">\n\n![logo](logo.png)\n</a>\n\nAFTER\n',
    "<table>\n<tr><td>\n\nleft **md**</td><td>\n\nAFTER right</td></tr>\n</table>\n",
    "<b>bold\n\nstill bold</b> AFTER\n",
  ];
  for (const source of cases) {
    const { page, settled } = await renderWatched(source);
    assert.ok(settled, source);
    assert.equal(tree(page), tree(await renderAsWritten(source)), source);
    assertPageShape(page, source);
  }
});

test("raw HTML left open cannot reach the page's own controls or the end of <main>", async () => {
  const cases = [
    "# w\n# <table>t\n",
    "# a<b>\n# w\n",
    "<span>\n",
    "<table>\n\n<div>\n",
    "<p>foo\n",
    '# T\n\ntext\n\n<p align="center">closing words\n',
    "a <div></div> ~~b <p>~~\n\nnext\n\n## Later\n\n[^1]: n\n\nx[^1]\n",
    "a <div></div><span>*<p>*</span> b\n\nnext\n\n## Later\n",
    "a <div></div><video>[<p>](javascript:x)\n\nnext\n\n## Later\n",
    "<table>\n\n| a |\n|---|\n| b |\n\n<li>x\n\nnext\n\n[^1]: n\n\ny[^1]\n",
    "<table>\n\na <table>\n\n<dd>x\n\nnext\n",
    "x[^1]\n\n## Next\n\n[^1]: <b>open <table>\n",
  ];
  for (const source of cases) {
    const { page, settled } = await renderWatched(source);
    assert.ok(settled, source);
    assertPageShape(page, source);
  }
});

test("well-formed raw HTML is written as before", async () => {
  const cases = [
    [
      "<details><summary>x</summary>\n\nSome *text*.\n\n- a\n- b\n\n</details>\n",
      "<!--line:1--><details><summary>x</summary><!--line:3--><p>Some <em>text</em>.</p>\n<!--line:5--><ul>\n" +
        "<li>a</li>\n<li>b</li>\n</ul>\n<!--line:8--></details>\n<!--line:9-->",
    ],
    [
      "<details>\n<summary>Setup</summary>\n\nRun it.\n\n</details>\n\nAfter\n",
      "<!--line:1--><details>\n<summary>Setup</summary><!--line:4--><p>Run it.</p>\n<!--line:6--></details>" +
        "<!--line:8--><p>After</p>\n<!--line:9-->",
    ],
    [
      '<div align="center">\n\n# Title\n\n</div>\n\ntext\n',
      '<!--line:1--><div align="center"><!--line:3--><h1 id="title">Title<a class="anchor" href="#title" ' +
        'aria-label="Permalink: Title"><svg aria-hidden="true" width="16" height="16"><use href="#tmr.icon-link"/>' +
        "</svg></a></h1>\n<!--line:5--></div><!--line:7--><p>text</p>\n<!--line:8-->",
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
  ];
  for (const [source, expected] of cases) assert.equal(await renderBody(source), expected, source);
});

test("a document's first raw tag inside nested blocks is checked against the scope it is in", async () => {
  const before = "Plain *text* first.\n\n";
  const closed = await renderWatched(`${before}> - an item with <b>bold</b> in it\n\nAfter\n`);
  assert.equal(closed.settled, false);
  assert.match(closed.page, /<li>an item with <b>bold<\/b> in it<\/li>/);
  assert.equal((await renderWatched(`${before}> - an item with <b>bold in it\n\nAfter\n`)).settled, true);
  assert.equal((await renderWatched(`${before}> - an item with </b> in it\n\nAfter\n`)).settled, true);
  assert.equal((await renderWatched(`${before}> - an item\n\n<div>\n\nheld\n\n</div>\n`)).settled, false);
  // The scopes around the first tag's scope keep counting after it closes.
  assert.equal((await renderWatched(`${before}> - an item with <b>bold</b>\n\n<div>\n\nheld\n`)).settled, true);
});

test("raw HTML that leaves end tags out reads as the browser reads it as written", async () => {
  for (const source of ["<ul><li>a<li>b</ul>\n", "<p>a<p>b\n\nend\n", "a <b><i>x</b>y</i>\n", "a </p> b </br>\n"]) {
    assert.equal(tree(await render(source, "t", colors)), tree(await renderAsWritten(source)), source);
  }
});

test("raw HTML nested more than 512 elements deep is refused", async () => {
  await assert.rejects(render("<div>".repeat(100_000), "t", colors), NestingTooDeep);
  await assert.rejects(render(`a ${"<span>".repeat(513)}\n`, "t", colors), NestingTooDeep);
  const page = await render(`<ul>${"<li>x".repeat(2000)}\n\n${"<div>".repeat(500)}\n`, "t", colors);
  assertPageShape(page, "2000 items and 500 divs");
});

test("raw HTML that needs settling takes time in proportion to its length", async () => {
  const n = 40_000;
  for (const source of [
    `<div>${"<span>".repeat(n)}${"<li></li>".repeat(n)}\n`,
    `a ${"<span>".repeat(n)}${"<dd></dd>".repeat(n)}\n`,
    `<ul>${"<li>x".repeat(n)}\n`,
    `<div>${"<b></i>".repeat(n)}\n`,
  ]) {
    const start = performance.now();
    await render(source, "t", colors).catch((error) => assert.ok(error instanceof NestingTooDeep));
    assert.ok(performance.now() - start < 2000, `${source.slice(0, 30)}: ${performance.now() - start} ms`);
  }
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

const NAMES = [...ALLOWED_ELEMENTS, "main", "nav", "template", "select", "button", "form", "table", "x-y"];

// Start tags, end tags, Markdown delimiters and words, with no character that would end the block around them.
// A nested soup closes each element it opens, innermost first, and writes no delimiters.
function soup(next, length, nested) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const open = [];
  let html = "";
  for (let index = 0; index < length; index++) {
    const roll = next();
    if (roll < 0.35) {
      const name = pick(NAMES);
      html += `<${name}>`;
      if (!VOID.has(name)) open.push(name);
    } else if (roll < 0.6 && !nested) html += `</${pick(NAMES)}>`;
    else if (roll < 0.6) html += open.length > 0 ? `</${open.pop()}>` : "x";
    else if (roll < 0.75 && !nested) html += pick(["~~", "*", "**", "_", "`"]);
    else html += pick(["x", " y ", "it's", "[z](u)"]);
  }
  if (nested) html += open.reverse().map((name) => `</${name}>`).join("");
  return html;
}

const VOID = new Set(["br", "hr", "img", "source", "wbr", "input"]);

function document(next) {
  const blocks = ["# Start", "## Next"];
  const count = 2 + Math.floor(next() * 6);
  const nested = next() < 0.4;
  const inline = () => soup(next, 1 + Math.floor(next() * 8), nested);
  for (let index = 0; index < count; index++) {
    const kind = Math.floor(next() * 12);
    if (kind === 0) blocks.push(`## Heading ${inline()}`);
    else if (kind === 1) blocks.push(`Some ${inline()} text[^n${index}]`);
    else if (kind === 2) blocks.push(`- item ${inline()}\n  - nested ${inline()}\n- next`);
    else if (kind === 3) blocks.push(`> quoted ${inline()}`);
    else if (kind === 4) blocks.push(`> [!NOTE]\n> alert ${inline()}`);
    else if (kind === 5) blocks.push(`| a | b |\n|---|---|\n| ${inline()} | ${inline()} |`);
    else if (kind === 6) blocks.push(`See [the ${inline()} link](x.md) and ~~struck ${inline()}~~ and *em ${inline()}*`);
    else if (kind === 7) blocks.push(`- item\n\n  <div>${inline()}`);
    else if (kind === 8) blocks.push(`[^n${index}]: note ${inline()}`);
    else blocks.push(`<div>${soup(next, 1 + Math.floor(next() * 10), nested)}${nested ? "</div>" : ""}`);
  }
  return `${blocks.join("\n\n")}\n\nlast[^n1]\n`;
}

test("random tag soups in every kind of block stay inside <main>", async () => {
  let balanced = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const source = document(random(seed));
    const { page, settled } = await renderWatched(source);
    const context = `seed ${seed}: ${JSON.stringify(source)}`;
    assertPageShape(page, context);
    if (!settled) balanced += 1;
  }
  // Both ways of writing the page are tried.
  assert.ok(balanced > 20 && balanced < 380, `${balanced} of 400 pages were written as they were`);
});
