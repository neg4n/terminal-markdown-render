const test = require("node:test");
const assert = require("node:assert/strict");

const { queueCalls } = require("../dist/queue.js");

const LIMITS = { maxLength: 50, timeoutMs: 50 };
const SPANS = [{ type: "keyword", start: 0, end: 3 }];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A queue of highlighter calls, as the highlighter sets it up.
function lexQueue(lex, onTimeout = () => {}) {
  return queueCalls({ run: lex, lengthOf: (code) => code.length, onTimeout, fallback: [], limits: LIMITS });
}

test("input over the length limit is not run and gets the fallback", async () => {
  let calls = 0;
  const highlight = lexQueue(async () => {
    calls++;
    return SPANS;
  });
  assert.deepEqual(await highlight("x".repeat(51)), []);
  assert.equal(calls, 0);
  assert.deepEqual(await highlight("x".repeat(50)), SPANS);
});

test("calls run one at a time, in order", async () => {
  let running = 0;
  let most = 0;
  const order = [];
  const highlight = lexQueue(async (code) => {
    running++;
    most = Math.max(most, running);
    order.push(code);
    await sleep(code === "a" ? 20 : 1);
    running--;
    return [{ type: "plain", start: 0, end: code.length }];
  });
  const results = await Promise.all(["a", "bb", "ccc"].map((code) => highlight(code)));
  assert.equal(most, 1);
  assert.deepEqual(order, ["a", "bb", "ccc"]);
  assert.deepEqual(
    results.map((spans) => spans[0].end),
    [1, 2, 3],
  );
});

test("a call that never answers gets the fallback and the next call still runs", async () => {
  let timeouts = 0;
  const highlight = lexQueue(
    (code) => (code === "hang" ? new Promise(() => {}) : Promise.resolve(SPANS)),
    () => timeouts++,
  );
  const hung = highlight("hang");
  const next = highlight("fine");
  assert.deepEqual(await hung, []);
  assert.equal(timeouts, 1);
  assert.deepEqual(await next, SPANS);
  assert.equal(timeouts, 1);
});

test("an answer after the timeout is dropped", async () => {
  const highlight = lexQueue(async () => {
    await sleep(LIMITS.timeoutMs * 3);
    return SPANS;
  });
  assert.deepEqual(await highlight("slow"), []);
});

test("an error reaches the caller and later calls still run", async () => {
  const highlight = lexQueue(async (code) => {
    if (code === "bad") throw new Error("lexer broke");
    return SPANS;
  });
  const bad = highlight("bad");
  const good = highlight("good");
  await assert.rejects(bad, /lexer broke/);
  assert.deepEqual(await good, SPANS);
});

test("a queue measures its input as told and falls back to its own value, as the diagram queue does", async () => {
  const seen = [];
  const render = queueCalls({
    run: async ({ code, scheme }) => {
      seen.push(scheme);
      return code === "hang" ? new Promise(() => {}) : `<svg>${code}</svg>`;
    },
    lengthOf: ({ code }) => code.length,
    onTimeout: () => {},
    fallback: null,
    limits: LIMITS,
  });
  assert.equal(await render({ code: "x".repeat(51), scheme: "dark" }), null);
  assert.equal(await render({ code: "hang", scheme: "dark" }), null);
  assert.equal(await render({ code: "a", scheme: "light" }), "<svg>a</svg>");
  assert.deepEqual(seen, ["dark", "light"]);
});
