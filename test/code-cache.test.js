const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

const twoBlocks = "```js\nconst a = 1;\n```\n\n```py\nimport b\n```\n";

test("a block whose code did not change is not sent to the highlighter again and paints the same", async () => {
  const { highlight, calls } = fakeHighlighter();
  const render = createRenderer({ highlight });
  const first = await render(twoBlocks, "test", colors);
  const second = await render(twoBlocks, "test", colors);
  assert.deepEqual(calls, ["const a = 1;", "import b"]);
  assert.equal(second, first);
  assert.match(second, /<span class="t-keyword">const<\/span> a = 1;/);
});

test("only a changed block is sent again, and the same code in another language is reused", async () => {
  const { highlight, calls } = fakeHighlighter();
  const render = createRenderer({ highlight });
  await render(twoBlocks, "test", colors);
  calls.length = 0;
  const page = await render("```ts\nconst a = 1;\n```\n\n```py\nimport c\n```\n", "test", colors);
  assert.deepEqual(calls, ["import c"]);
  assert.match(page, /<code class="language-ts"><span class="t-keyword">const<\/span> a = 1;/);
});

test("a block that got no spans or whose highlighting failed is sent again on the next render", async () => {
  const calls = [];
  async function highlight(code) {
    calls.push(code);
    if (code === "fails") throw new Error("lexer crashed");
    return [];
  }
  const render = createRenderer({ highlight });
  const source = "```js\nnothing\n```\n\n```js\nfails\n```\n";
  await render(source, "test", colors);
  await render(source, "test", colors);
  assert.deepEqual(calls, ["nothing", "fails", "nothing", "fails"]);
});

test("renderers do not share painted blocks", async () => {
  const one = fakeHighlighter();
  const two = fakeHighlighter();
  await createRenderer({ highlight: one.highlight })(twoBlocks, "test", colors);
  await createRenderer({ highlight: two.highlight })(twoBlocks, "test", colors);
  assert.deepEqual(two.calls, ["const a = 1;", "import b"]);
});
