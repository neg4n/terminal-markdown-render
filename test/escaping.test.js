const assert = require("node:assert/strict");
const { test } = require("node:test");

const { colors, fileUrl, renderBody } = require("./renderer");
const { createRenderer } = require("../dist/render.js");

test("HTML special characters in text are escaped", async () => {
  const body = await renderBody(`Tom & Jerry say 1 < 2 > 0 and "hi" it's\n`);
  assert.match(body, /<p>Tom &amp; Jerry say 1 &lt; 2 &gt; 0 and &quot;hi&quot; it&#39;s<\/p>/);
});

test("HTML special characters in a code span are escaped", async () => {
  const body = await renderBody("`<b>&`\n");
  assert.match(body, /<code>&lt;b&gt;&amp;<\/code>/);
});

test("the title is escaped", async () => {
  const html = await createRenderer({ highlight: async () => [], fileUrl })("", "<a & b>", colors);
  assert.match(html, /<title>&#60;a &#38; b&#62;<\/title>/);
});
