const assert = require("node:assert/strict");
const { test } = require("node:test");

const { hidden } = require("./fake-electron");
const { createHighlighter } = require("../dist/highlight.js");

// The codes of each call the hidden window was given, by their first character.
function callsSince(start) {
  return hidden.scripts.slice(start).map((script) => {
    const codes = JSON.parse(/for \(const code of (\[[\s\S]*?\])\) lists/.exec(script)[1]);
    return codes.map((code) => `${code[0]}${code.length}`);
  });
}

const keyword = [{ type: "keyword", start: 0, end: 1 }];

test("no call carries more than 100,000 characters of code", async () => {
  hidden.lex = async () => keyword;
  const start = hidden.scripts.length;
  const highlight = createHighlighter();
  const codes = ["a", "b", "c"].map((letter) => letter.repeat(60_000));
  assert.deepEqual(await highlight(codes), [keyword, keyword, keyword]);
  assert.deepEqual(callsSince(start), [["a60000"], ["b60000"], ["c60000"]]);
});

test("a call that fails does not take the spans a code got from an earlier call", async () => {
  let calls = 0;
  hidden.lex = async (code) => {
    if (code[0] === "b") throw new Error("lexer crashed");
    calls++;
    return keyword;
  };
  const highlight = createHighlighter();
  const a = "a".repeat(60_000);
  const b = "b".repeat(50_000);
  assert.deepEqual(await highlight([a, b, a]), [keyword, [], keyword]);
  assert.equal(calls, 1);
});
