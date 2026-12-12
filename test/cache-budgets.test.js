const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors } = require("./renderer");

const SMALL = 1_500;
const budgets = (small) => ({ painted: 8_000_000, formulas: 4_000_000, images: 8_000_000, ...small });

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

const many = (write) => Array.from({ length: 10 }, (_, index) => write(index)).join("\n");
const formulas = (letter) => many((index) => `$${letter}${index}%${"c".repeat(800)}\n{}$\n`);
const blocks = (letter) => many((index) => "```js\n" + letter + index + "x".repeat(30) + "\n```\n");
const diagrams = (letter) => many((index) => "```mermaid\n" + letter + index + "%%" + "c".repeat(800) + "\n```\n");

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
  assert.ok(rendered.filter((letter) => letter === "a").length >= 19);
  assert.ok(highlighted.filter((code) => code.startsWith("a")).length >= 19);
});
