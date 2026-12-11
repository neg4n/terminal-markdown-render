const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors } = require("./renderer");

const source = "```js\nconst a = 1;\n```\n\n```mermaid\ngraph TD\n```\n";

// A highlighter that answers only when told to, recording the codes it was given.
function slowHighlighter() {
  const calls = [];
  let answer = () => {};
  const started = new Promise((resolve) => {
    answer = resolve;
  });
  let release;
  const highlight = (codes) => {
    calls.push(...codes);
    answer();
    return new Promise((resolve) => {
      release = () => resolve(codes.map((code) => [{ type: "keyword", start: 0, end: code.length }]));
    });
  };
  return { highlight, calls, started, release: () => release() };
}

test("a render aborted while the highlighter works rejects before drawing, and keeps what was highlighted", async () => {
  const slow = slowHighlighter();
  const diagrams = [];
  const render = createRenderer({
    highlight: slow.highlight,
    diagram: async (code) => {
      diagrams.push(code);
      return "<svg/>";
    },
  });
  const controller = new AbortController();
  const rendering = render(source, "test", colors, controller.signal);
  await slow.started;
  controller.abort();
  slow.release();
  await assert.rejects(rendering, { name: "AbortError" });
  assert.deepEqual(diagrams, []);
  const page = await render(source, "test", colors);
  assert.deepEqual(slow.calls, ["const a = 1;"]);
  assert.deepEqual(diagrams, ["graph TD"]);
  assert.match(page, /<span class="t-keyword">const a = 1;<\/span>/);
});

test("a render whose signal is already aborted calls neither the highlighter nor the diagram function", async () => {
  const calls = [];
  const render = createRenderer({
    highlight: async (codes) => (calls.push(...codes), codes.map(() => [])),
    diagram: async (code) => (calls.push(code), "<svg/>"),
  });
  await assert.rejects(render(source, "test", colors, AbortSignal.abort()), { name: "AbortError" });
  assert.deepEqual(calls, []);
});

test("a render whose signal is never aborted renders as without one", async () => {
  const render = createRenderer({ highlight: async (codes) => codes.map(() => []) });
  const signal = new AbortController().signal;
  assert.equal(await render(source, "test", colors, signal), await render(source, "test", colors));
});
