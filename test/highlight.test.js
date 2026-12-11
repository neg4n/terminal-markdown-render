const assert = require("node:assert/strict");
const { mock, test } = require("node:test");

const { hidden, settle } = require("./fake-electron");
const { createHighlighter } = require("../dist/highlight.js");

// Each code gets one span whose type tells the codes apart by their first character.
const spansOf = (code) => [{ type: code[0] === "a" ? "keyword" : "string", start: 0, end: 1 }];
const keyword = spansOf("a");

// Makes the hidden window lex with `answer`, and returns the codes it lexed, grouped by the call they came in and
// written as their first character and length.
function recordCalls(answer = async (code) => spansOf(code)) {
  const calls = new Map();
  hidden.lex = async (code) => {
    const call = hidden.scripts.length;
    calls.set(call, [...(calls.get(call) ?? []), `${code[0]}${code.length}`]);
    return answer(code);
  };
  return () => [...calls.values()];
}

test("no call carries more than 100,000 characters of code", async () => {
  const calls = recordCalls();
  const highlight = createHighlighter();
  const codes = ["a", "b", "c"].map((letter) => letter.repeat(60_000));
  assert.deepEqual(await highlight(codes), [keyword, spansOf("b"), spansOf("c")]);
  assert.deepEqual(calls(), [["a60000"], ["b60000"], ["c60000"]]);
});

test("codes that add up to 100,000 characters go in one call, and the next code starts another", async () => {
  const calls = recordCalls();
  const highlight = createHighlighter();
  await highlight(["a".repeat(40_000), "b".repeat(60_000), "c"]);
  assert.deepEqual(calls(), [["a40000", "b60000"], ["c1"]]);
});

test("a code over 100,000 characters is never sent and gets no spans; the others get their own", async () => {
  const calls = recordCalls();
  const highlight = createHighlighter();
  const a = "a".repeat(10);
  const long = "x".repeat(100_001);
  const longest = "b".repeat(100_000);
  assert.deepEqual(await highlight([a, long, longest, a]), [keyword, [], spansOf("b"), keyword]);
  assert.deepEqual(calls().flat().sort(), ["a10", "b100000"]);
});

test("a call that fails does not take the spans a code got from an earlier call", async () => {
  const calls = recordCalls(async (code) => {
    if (code[0] === "b") throw new Error("lexer crashed");
    return spansOf(code);
  });
  const highlight = createHighlighter();
  const a = "a".repeat(60_000);
  const b = "b".repeat(50_000);
  assert.deepEqual(await highlight([a, b, a]), [keyword, [], keyword]);
  assert.equal(calls().flat().filter((code) => code === "a60000").length, 1);
});

test("a call that fails once is tried again in a fresh window", async () => {
  let failures = 1;
  recordCalls(async (code) => {
    if (failures-- > 0) throw new Error("device lost");
    return spansOf(code);
  });
  const firstWindow = hidden.windows.length;
  const highlight = createHighlighter();
  assert.deepEqual(await highlight(["a"]), [keyword]);
  const windows = hidden.windows.slice(firstWindow);
  assert.equal(windows.length, 2);
  assert.equal(windows[0].isDestroyed(), true);
  assert.equal(windows[1].isDestroyed(), false);
});

test("a call that takes too long gives its codes no spans and its window is destroyed", async (t) => {
  t.after(() => {
    hidden.gate = null;
  });
  mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => mock.timers.reset());
  recordCalls();
  // The window never answers.
  hidden.gate = () => new Promise(() => {});
  const firstWindow = hidden.windows.length;
  const highlight = createHighlighter();
  const answer = highlight(["a", "b"]);
  await settle();
  mock.timers.tick(10_000);
  assert.deepEqual(await answer, [[], []]);
  assert.equal(hidden.windows[firstWindow].isDestroyed(), true);
});
