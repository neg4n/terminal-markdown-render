const assert = require("node:assert/strict");
const { test } = require("node:test");

const { fakeHighlighter, renderBody } = require("./renderer");

test("a fenced block with a language is painted with the highlighter's spans", async () => {
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody("```js\nconst a = 1 < 2;\n```\n", highlight);
  assert.deepEqual(calls, ["const a = 1 < 2;"]);
  assert.match(body, /<code class="language-js"><span class="t-keyword">const<\/span> a = 1 &#60; 2;\n<\/code>/);
});

test("a fenced block without a language is not highlighted", async () => {
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody("```\nconst a = 1;\n```\n", highlight);
  assert.deepEqual(calls, []);
  assert.match(body, /<pre><code>const a = 1;\n<\/code><\/pre>/);
});

test("a fenced block in a plain-text language is not highlighted", async () => {
  const { highlight, calls } = fakeHighlighter();
  await renderBody("```text\nconst a = 1;\n```\n", highlight);
  assert.deepEqual(calls, []);
});
