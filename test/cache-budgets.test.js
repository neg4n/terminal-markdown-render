const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors } = require("./renderer");

// The caches keep what is rendered lately within their budgets. Each test gives one cache a budget that two of its
// entries fit in only when their keys count, renders A, B and A again, and sees whether A was made again.
const SMALL = 1_500;
const budgets = (small) => ({ painted: 8_000_000, formulas: 4_000_000, images: 8_000_000, ...small });

// Records each formula KaTeX renders while `run` runs. The renderer loads KaTeX as an ES module.
async function katexCalls(run) {
  const katex = (await import("katex")).default;
  const calls = [];
  const original = katex.renderToString;
  katex.renderToString = (tex, options) => {
    calls.push(tex[0]);
    return original(tex, options);
  };
  try {
    await run();
  } finally {
    katex.renderToString = original;
  }
  return calls;
}

test("the formula cache counts the TeX, not only the HTML, against its budget", async () => {
  const render = createRenderer({
    highlight: async (codes) => codes.map(() => []),
    budgets: budgets({ formulas: SMALL }),
  });
  // A long comment makes a long key for a formula whose HTML is short.
  const formula = (letter) => `$${letter}%${"c".repeat(1_000)}\n{}$\n`;
  const calls = await katexCalls(async () => {
    for (const letter of ["a", "b", "a"]) await render(formula(letter), "test", colors);
  });
  assert.deepEqual(calls, ["a", "b", "a"]);
});

test("the painted-code cache counts the painted HTML against its budget", async () => {
  const calls = [];
  const render = createRenderer({
    highlight: async (codes) => {
      calls.push(...codes.map((code) => code[0]));
      // Every character its own span, so the painted HTML is many times the code.
      return codes.map((code) => [...code].map((_, start) => ({ type: "keyword", start, end: start + 1 })));
    },
    budgets: budgets({ painted: SMALL }),
  });
  const block = (letter) => "```js\n" + letter.repeat(30) + "\n```\n";
  for (const letter of ["a", "b", "a"]) await render(block(letter), "test", colors);
  assert.deepEqual(calls, ["a", "b", "a"]);
});

test("the diagram cache counts the diagram's source against its budget", async () => {
  const calls = [];
  const render = createRenderer({
    highlight: async (codes) => codes.map(() => []),
    diagram: async (code) => {
      calls.push(code[0]);
      return '<svg xmlns="http://www.w3.org/2000/svg"/>';
    },
    budgets: budgets({ images: SMALL }),
  });
  const diagram = (letter) => "```mermaid\n" + letter + "%%" + "c".repeat(1_000) + "\n```\n";
  for (const letter of ["a", "b", "a"]) await render(diagram(letter), "test", colors);
  assert.deepEqual(calls, ["a", "b", "a"]);
});
