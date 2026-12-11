const test = require("node:test");
const assert = require("node:assert/strict");

const { queueLexer } = require("../dist/lex-queue.js");

const LIMITS = { maxLength: 50, timeoutMs: 50 };
const SPANS = [{ type: "keyword", start: 0, end: 3 }];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("code over the length limit is not lexed", async () => {
  let calls = 0;
  const highlight = queueLexer({
    lex: async () => {
      calls++;
      return SPANS;
    },
    onTimeout: () => {},
    limits: LIMITS,
  });
  assert.deepEqual(await highlight("x".repeat(51)), []);
  assert.equal(calls, 0);
  assert.deepEqual(await highlight("x".repeat(50)), SPANS);
});

test("calls run one at a time, in order", async () => {
  let running = 0;
  let most = 0;
  const order = [];
  const highlight = queueLexer({
    lex: async (code) => {
      running++;
      most = Math.max(most, running);
      order.push(code);
      await sleep(code === "a" ? 20 : 1);
      running--;
      return [{ type: "plain", start: 0, end: code.length }];
    },
    onTimeout: () => {},
    limits: LIMITS,
  });
  const results = await Promise.all(["a", "bb", "ccc"].map((code) => highlight(code)));
  assert.equal(most, 1);
  assert.deepEqual(order, ["a", "bb", "ccc"]);
  assert.deepEqual(
    results.map((spans) => spans[0].end),
    [1, 2, 3],
  );
});

test("a call that never answers resolves with no spans and the next call still runs", async () => {
  let timeouts = 0;
  const highlight = queueLexer({
    lex: (code) => (code === "hang" ? new Promise(() => {}) : Promise.resolve(SPANS)),
    onTimeout: () => timeouts++,
    limits: LIMITS,
  });
  const hung = highlight("hang");
  const next = highlight("fine");
  assert.deepEqual(await hung, []);
  assert.equal(timeouts, 1);
  assert.deepEqual(await next, SPANS);
  assert.equal(timeouts, 1);
});

test("an answer after the timeout is dropped", async () => {
  const highlight = queueLexer({
    lex: async () => {
      await sleep(LIMITS.timeoutMs * 3);
      return SPANS;
    },
    onTimeout: () => {},
    limits: LIMITS,
  });
  assert.deepEqual(await highlight("slow"), []);
});

test("a lexer error reaches the caller and later calls still run", async () => {
  const highlight = queueLexer({
    lex: async (code) => {
      if (code === "bad") throw new Error("lexer broke");
      return SPANS;
    },
    onTimeout: () => {},
    limits: LIMITS,
  });
  const bad = highlight("bad");
  const good = highlight("good");
  await assert.rejects(bad, /lexer broke/);
  assert.deepEqual(await good, SPANS);
});
