const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter, renderBody } = require("./renderer");

// Records each formula KaTeX renders while `run` runs. The renderer loads KaTeX as an ES module.
async function katexCalls(run) {
  const katex = (await import("katex")).default;
  const calls = [];
  const original = katex.renderToString;
  katex.renderToString = (tex, options) => {
    calls.push(`${options.displayMode ? "display" : "inline"}:${tex}`);
    return original(tex, options);
  };
  try {
    await run();
  } finally {
    katex.renderToString = original;
  }
  return calls;
}

const source = "$x^2$ and $x^2$ and $$x^2$$\n\n```math\nx^2\n```\n";

test("a formula rendered before, in the same display mode, is not rendered again and shows the same", async () => {
  const render = createRenderer({ highlight: fakeHighlighter().highlight });
  const pages = [];
  const calls = await katexCalls(async () => {
    pages.push(await render(source, "test", colors));
    pages.push(await render(source, "test", colors));
  });
  assert.deepEqual(calls, ["inline:x^2", "display:x^2"]);
  assert.equal(pages[1], pages[0]);
  assert.equal(pages[0].match(/<span class="katex">/g).length, 4);
});

test("renderers do not share rendered formulas", async () => {
  const calls = await katexCalls(async () => {
    await renderBody("$y$");
    await renderBody("$y$");
  });
  assert.deepEqual(calls, ["inline:y", "inline:y"]);
});
