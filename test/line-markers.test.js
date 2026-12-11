const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseFragment } = require("parse5");

const { renderBody } = require("./renderer");

// The scroll sync script in app.ts reads the markers anywhere in <main>, as a browser builds it.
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

test("blocks nested in a list get no markers of their own", async () => {
  const body = await renderBody("- one\n\n  nested paragraph\n");
  assert.deepEqual([...body.matchAll(/<!--line:(\d+)-->/g)].map((match) => match[1]), ["1", "4"]);
});

test("a document with tens of thousands of blocks renders with its markers", async () => {
  const body = await renderBody("word\n\n".repeat(40_000));
  assert.match(body, /<!--line:79999--><p>word<\/p>\n<!--line:80001-->$/);
});
