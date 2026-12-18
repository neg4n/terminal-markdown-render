const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { parseFragment } = require("parse5");

const { DOCUMENTS } = require("./lazy-modules-child");
const { edit, spanningDocument } = require("./page-edits");
const { random } = require("./random");
const { renderBody } = require("./renderer");

function markerLines(body) {
  return [...body.matchAll(/<!--line:(\d+)-->/g)].map((match) => Number(match[1]));
}

function lineCount(source) {
  const text = source.replace(/\r\n?/g, "\n");
  if (text === "") return 0;
  return text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
}

const EXTENSION_BLOCKS = [
  ["a frontmatter table", "---\ntitle: x\nlist: [1, 2]\n---\n\nAfter\n", [1, 6, 7]],
  ["frontmatter that is not a map", "---\n[unclosed\n---\n\nAfter\n", [1, 5, 6]],
  ["empty frontmatter", "---\n---\n\nAfter\n", [4, 5]],
  ["a display formula", "$$\nx^2\n\ny\n$$\n\nAfter\n", [1, 7, 8]],
  ["an unclosed display formula", "$$\nx^2\n\nAfter\n", [1, 4, 5]],
  ["footnote definitions", "Cites[^a] it.\n\n[^a]: A note\nlazy line\n\n    indented\n\n[^b]: B\n\nAfter\n", [1, 3, 8, 10, 11]],
  ["an alert", "> [!NOTE]\n> An alert\n>\n> - item\n\nAfter\n", [1, 6, 7]],
  ["nested quotes", "> one\n> > two\n> > > three\n\nAfter\n", [1, 5, 6]],
  ["nested lists", "- a\n  - b\n    1. c\n\n  more\n\nAfter\n", [1, 7, 8]],
];

for (const [name, source, lines] of EXTENSION_BLOCKS) {
  test(`the block after ${name} is marked at its source line`, async () => {
    assert.deepEqual(markerLines(await renderBody(source)), lines);
  });
}

const FORMS = [
  () => "---\ntitle: x\nlist: [1, 2]\n---",
  () => "$$\nx^2\n\ny$$\n$$",
  () => "Cites[^n] it.",
  () => "[^n]: A note\nlazy line\n\n    indented more\n\n[^m]: Another",
  () => "> [!NOTE]\n> An alert\n> - item",
  () => "> one\n> > two\n> > > three",
  () => "- a\n  - b\n    1. c\n\n  more",
  () => "<div>\n\n*raw*\n\n</div>",
  () => "| a | b |\n|---|---|\n| $x$ | :smile: |",
  () => "```js\nlet x;\n\n\n```",
  () => "~~~\nunclosed",
  () => "Setext\n===",
  () => "    indented code\n\n    more",
  () => "Text with $inline$ and $$display$$ math.",
  () => "# Heading :tada:",
  () => "   \n\t",
  () => "<!-- comment\nover lines -->",
  () => "$$\nunclosed math",
];
const SEPARATORS = ["\n", "\n\n", "\n \n", "\n\n\n", "\r\n\r\n", "\r\r"];

function generatedDocument(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  const parts = [];
  const count = 1 + Math.floor(next() * 8);
  for (let index = 0; index < count; index++) parts.push(pick(FORMS)(), pick(SEPARATORS));
  if (next() < 0.5) parts.pop();
  return parts.join("");
}

function propertyDocuments() {
  const fixtures = path.join(__dirname, "fixtures");
  const documents = fs
    .readdirSync(fixtures)
    .filter((name) => name.endsWith(".md"))
    .map((name) => fs.readFileSync(path.join(fixtures, name), "utf8"));
  for (const name of ["README.md", "CHANGELOG.md"]) {
    documents.push(fs.readFileSync(path.join(__dirname, "..", name), "utf8"));
  }
  documents.push(...Object.values(DOCUMENTS));
  for (let seed = 1; seed <= 20; seed++) {
    const next = random(seed);
    let source = spanningDocument(next);
    documents.push(source);
    for (let step = 0; step < 3; step++) documents.push((source = edit(source, next).source));
  }
  for (let seed = 1; seed <= 200; seed++) documents.push(generatedDocument(random(seed)));
  return documents;
}

test("every block is marked at a line of its own and the end marker at the line count plus one", async () => {
  for (const source of propertyDocuments()) {
    const lines = markerLines(await renderBody(source));
    const text = source.replace(/\r\n?/g, "\n").split("\n");
    assert.equal(lines.at(-1), lineCount(source) + 1, JSON.stringify(source));
    lines.forEach((line, index) => {
      if (index > 0) assert.ok(lines[index - 1] < line, JSON.stringify(source));
      if (index < lines.length - 1) assert.notEqual((text[line - 1] ?? "").trim(), "", JSON.stringify(source));
    });
  }
});

test("the blocks inside a <details> that spans them keep their markers inside it", async () => {
  const body = await renderBody("<details>\n<summary>More</summary>\n\nHidden text.\n\n- a\n\n</details>\n\nAfter\n");
  const lines = [];
  const visit = (node, inDetails) => {
    const match = node.nodeName === "#comment" ? /^line:(\d+)$/.exec(node.data) : null;
    if (match) lines.push([Number(match[1]), inDetails]);
    for (const child of node.childNodes ?? []) visit(child, inDetails || node.tagName === "details");
  };
  visit(parseFragment(body), false);
  assert.deepEqual(lines, [
    [1, false],
    [4, true],
    [6, true],
    [8, true],
    [10, false],
    [11, false],
  ]);
});

test("a line marker precedes each top-level block with its source line", async () => {
  const source = "# Title\n\nFirst paragraph\nstill first.\n\n- one\n- two\n\n```js\nx\n```\n";
  const body = await renderBody(source);
  assert.match(body, /^<!--line:1--><h1/);
  assert.match(body, /<!--line:3--><p>First paragraph/);
  assert.match(body, /<!--line:6--><ul>/);
  assert.match(body, /<!--line:9--><div class="code-block"><pre>/);
  assert.match(body, /<!--line:12-->$/);
});

test("the closing marker follows the last line when the file has no final newline", async () => {
  const body = await renderBody("one\n\ntwo");
  assert.match(body, /<!--line:3--><p>two<\/p>\n<!--line:4-->$/);
});

test("two blocks that start on the same line share its one marker", async () => {
  const body = await renderBody("* \u00a0\n\nnext\n");
  assert.deepEqual(markerLines(body), [1, 3, 4]);
  assert.match(body, /^<!--line:1--><ul>\n<li><\/li>\n<\/ul>\n<p> \u00a0<\/p>\n<!--line:3-->/);
});

test("line markers increase through a page whose raw HTML moves blocks out of an unclosed table", async () => {
  for (const source of ["<table>\n\n<div>\n\nx\n\ny\n", "<table>\n\n<h5>\n\n#\n", "a\n\n<table>\n\n<code>\n\n/\n\nb\n"]) {
    const lines = markerLines(await renderBody(source));
    assert.ok(
      lines.every((line, index) => index === 0 || line > lines[index - 1]),
      `${JSON.stringify(source)}: ${lines.join(" ")}`,
    );
    assert.equal(lines[0], 1, JSON.stringify(source));
    assert.equal(lines.at(-1), lineCount(source) + 1, JSON.stringify(source));
  }
});

test("blocks nested in a list get no markers of their own", async () => {
  const body = await renderBody("- one\n\n  nested paragraph\n");
  assert.deepEqual([...body.matchAll(/<!--line:(\d+)-->/g)].map((match) => match[1]), ["1", "4"]);
});

test("a document with tens of thousands of blocks renders with its markers", async () => {
  const body = await renderBody("word\n\n".repeat(40_000));
  assert.match(body, /<!--line:79999--><p>word<\/p>\n<!--line:80001-->$/);
});
