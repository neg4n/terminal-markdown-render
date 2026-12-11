const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors } = require("./renderer");

// The caches keep what is rendered lately within their budgets, besides what the last render used. Each test gives
// one cache a budget that two of its entries fit in only when their keys count, renders A, B, C and A again, and
// sees whether A was made again.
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
    for (const letter of ["a", "b", "c", "a"]) await render(formula(letter), "test", colors);
  });
  assert.deepEqual(calls, ["a", "b", "c", "a"]);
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
  for (const letter of ["a", "b", "c", "a"]) await render(block(letter), "test", colors);
  assert.deepEqual(calls, ["a", "b", "c", "a"]);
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
  for (const letter of ["a", "b", "c", "a"]) await render(diagram(letter), "test", colors);
  assert.deepEqual(calls, ["a", "b", "c", "a"]);
});

// Ten entries for one cache, each over half the SMALL budget, so at most one of them fits in it.
const many = (write) => Array.from({ length: 10 }, (_, index) => write(index)).join("\n");
const formulas = (letter) => many((index) => `$${letter}${index}%${"c".repeat(800)}\n{}$\n`);
const blocks = (letter) => many((index) => "```js\n" + letter + index + "x".repeat(30) + "\n```\n");
const diagrams = (letter) => many((index) => "```mermaid\n" + letter + index + "%%" + "c".repeat(800) + "\n```\n");

// A highlighter that paints every character on its own, so the painted HTML is many times the code.
function recordingHighlighter(calls) {
  return async (codes) => {
    calls.push(...codes);
    return codes.map((code) => [...code].map((_, start) => ({ type: "keyword", start, end: start + 1 })));
  };
}

const noSpans = async (codes) => codes.map(() => []);

test("a document whose formulas exceed the budget renders none of them again on its next render", async () => {
  const render = createRenderer({ highlight: noSpans, budgets: budgets({ formulas: SMALL }) });
  const calls = await katexCalls(async () => {
    await render(formulas("a"), "test", colors);
    await render(formulas("a"), "test", colors);
  });
  assert.equal(calls.length, 10);
});

test("a document whose code exceeds the budget sends none of it again on its next render", async () => {
  const calls = [];
  const render = createRenderer({ highlight: recordingHighlighter(calls), budgets: budgets({ painted: SMALL }) });
  await render(blocks("a"), "test", colors);
  await render(blocks("a"), "test", colors);
  assert.equal(calls.length, 10);
});

test("a document whose diagrams exceed the budget draws none of them again on its next render", async () => {
  const calls = [];
  const render = createRenderer({
    highlight: noSpans,
    diagram: async (code) => {
      calls.push(code);
      return '<svg xmlns="http://www.w3.org/2000/svg"/>';
    },
    budgets: budgets({ images: SMALL }),
  });
  await render(diagrams("a"), "test", colors);
  await render(diagrams("a"), "test", colors);
  assert.equal(calls.length, 10);
});

test("the formulas and code of a document no longer shown go down to the budget", async () => {
  const highlighted = [];
  const render = createRenderer({
    highlight: recordingHighlighter(highlighted),
    budgets: budgets({ formulas: SMALL, painted: SMALL }),
  });
  const document = (letter) => `${formulas(letter)}\n${blocks(letter)}`;
  const rendered = await katexCalls(async () => {
    for (const letter of ["a", "b", "a"]) await render(document(letter), "test", colors);
  });
  // A's ten of each again, but for the one that may still fit in the budget.
  assert.ok(rendered.filter((letter) => letter === "a").length >= 19);
  assert.ok(highlighted.filter((code) => code.startsWith("a")).length >= 19);
});
