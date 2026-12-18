const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { parse, parseFragment, serialize } = require("parse5");

const { blocksHtml, joinParts, markerHtml } = require("../dist/page-parts.js");
const { createPageRenderer, createRenderer } = require("../dist/render.js");
const { comparable, diagram, highlight, SOURCE } = require("./mixed");
const { spanningDocument } = require("./page-edits");
const { random } = require("./random");
const { colors, fakeHighlighter, pageThatCannotBePatched } = require("./renderer");

const EXPECTED = fs.readFileSync(path.join(__dirname, "fixtures", "mixed.html"), "utf8");
const README = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");

const partsOf = (source) => createPageRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);

test("the parts of the mixed document join to the page captured before", async () => {
  const parts = await createPageRenderer({ highlight, diagram })(SOURCE, "mixed.md", colors);
  assert.equal(comparable(joinParts(parts)), EXPECTED);
  assert.equal(parts.kind, "patchable");
});

test("the parts of the README join to the page the renderer gives", async () => {
  const { highlight } = fakeHighlighter();
  const parts = await createPageRenderer({ highlight })(README, "README.md", colors);
  assert.equal(joinParts(parts), await createRenderer({ highlight })(README, "README.md", colors));
  assert.equal(parts.kind, "patchable");
  assert.ok(parts.blocks.length > 20);
  for (const { html } of parts.blocks) {
    const topLevel = parseFragment(html).childNodes.filter((node) => node.nodeName === "#comment");
    assert.ok(!topLevel.some((node) => node.data.startsWith("line:")), html);
  }
});

test("each block holds what follows its marker, with the footnotes and the end marker in the tail", async () => {
  const parts = await partsOf("# Title\n\nText[^1].\n\n[^1]: A note.\n");
  assert.deepEqual(
    parts.blocks.map(({ line }) => line),
    [1, 3, 5],
  );
  assert.match(parts.blocks[0].html, /^<h1 id="title">Title/);
  assert.match(parts.blocks[1].html, /^<p>Text<sup>/);
  assert.equal(parts.blocks[2].html, "");
  assert.match(parts.tail.html, /^<section data-footnotes class="footnotes">/);
  assert.equal(parts.tail.line, 6);
  assert.equal(parts.outline, '<li class="outline-level-1"><a href="#title">Title</a></li>');
});

test("a page whose raw HTML stays within its blocks is patchable", async () => {
  assert.equal((await partsOf("Text\n\n<details><summary>S</summary>Body</details>\n\nMore\n")).kind, "patchable");
});

test("the blocks a raw element spans are one block, from the one that opens it to the one that closes it", async () => {
  const parts = await partsOf("Before\n\n<details>\n\nInside\n\n</details>\n\nAfter\n");
  assert.equal(parts.kind, "patchable");
  assert.deepEqual(
    parts.blocks.map(({ line }) => line),
    [1, 3, 9],
  );
  assert.equal(parts.blocks[1].html, `<details>${markerHtml(5)}<p>Inside</p>\n${markerHtml(7)}</details>`);
});

const main = parse("<main></main>").childNodes[0].childNodes[1].childNodes[0];
const inMain = (html) => serialize(parseFragment(main, html));

test("each block of a document with spanning raw elements reads on its own as it reads in the page", async () => {
  const next = random(7);
  for (let round = 0; round < 60; round++) {
    const source = spanningDocument(next);
    const parts = await partsOf(source);
    assert.equal(parts.kind, "patchable", source);
    const entries = [...parts.blocks.map((block) => blocksHtml([block])), parts.tail.html + markerHtml(parts.tail.line)];
    assert.equal(entries.map(inMain).join(""), inMain(entries.join("")), source);
  }
});

test("raw HTML that is not simply balanced makes the page not patchable, and its parts still join", async () => {
  const source = pageThatCannotBePatched("Text\n");
  const { highlight } = fakeHighlighter();
  const parts = await createPageRenderer({ highlight })(source, "test", colors);
  assert.equal(parts.kind, "whole");
  assert.equal(joinParts(parts), await createRenderer({ highlight })(source, "test", colors));
});
