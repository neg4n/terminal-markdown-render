const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { joinParts } = require("../dist/page-parts.js");
const { createPageRenderer, createRenderer } = require("../dist/render.js");
const { comparable, diagram, highlight, SOURCE } = require("./mixed");
const { colors, fakeHighlighter } = require("./renderer");

const EXPECTED = fs.readFileSync(path.join(__dirname, "fixtures", "mixed.html"), "utf8");
const README = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");

const partsOf = (source) => createPageRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);

test("the parts of the mixed document join to the page captured before", async () => {
  const parts = await createPageRenderer({ highlight, diagram })(SOURCE, "mixed.md", colors);
  assert.equal(comparable(joinParts(parts)), EXPECTED);
});

test("the parts of the README join to the page the renderer gives", async () => {
  const { highlight } = fakeHighlighter();
  const parts = await createPageRenderer({ highlight })(README, "README.md", colors);
  assert.equal(joinParts(parts), await createRenderer({ highlight })(README, "README.md", colors));
  assert.equal(parts.patchable, true);
  assert.ok(parts.blocks.length > 20);
  for (const { html } of parts.blocks) assert.doesNotMatch(html, /<!--line:/);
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
  assert.equal(parts.outline, null);
});

test("a page whose raw HTML stays within its blocks is patchable", async () => {
  assert.equal((await partsOf("Text\n\n<details><summary>S</summary>Body</details>\n\nMore\n")).patchable, true);
});

test("a raw element that holds the blocks after it makes the page not patchable", async () => {
  assert.equal((await partsOf("<details>\n\nInside\n\n</details>\n\nAfter\n")).patchable, false);
});

test("raw HTML that is not simply balanced makes the page not patchable, and its parts still join", async () => {
  const source = "<div>\n\n*a*</b>\n\nText\n";
  const { highlight } = fakeHighlighter();
  const parts = await createPageRenderer({ highlight })(source, "test", colors);
  assert.equal(parts.patchable, false);
  assert.equal(joinParts(parts), await createRenderer({ highlight })(source, "test", colors));
});
