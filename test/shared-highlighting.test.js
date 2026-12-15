const assert = require("node:assert/strict");
const { test } = require("node:test");

const { hidden, answerAll, holdCalls, settle } = require("./fake-electron");
const { createHighlighter } = require("../dist/highlight.js");
const { createRenderer } = require("../dist/render.js");
const { colors } = require("./renderer");

const block = (letter) => "```js\n" + letter.repeat(45_000) + "\n```\n\n";
const fiveBlocks = ["a", "b", "c", "d", "e"].map(block).join("");

const paintedBlocks = (page) => page.match(/<code class="language-js"><span class="t-keyword">/g)?.length ?? 0;

test("a render that replaces an aborted one lexes no code twice and paints every block", async () => {
  const lexed = [];
  hidden.lexWith(async (code) => {
    lexed.push(code[0]);
    return [{ type: "keyword", start: 0, end: 1 }];
  });
  const releases = holdCalls();
  const render = createRenderer({ highlight: createHighlighter() });
  const first = new AbortController();
  const one = render(fiveBlocks, "test", colors, { signal: first.signal }).then(
    () => "rendered",
    (error) => error.name,
  );
  // The first window starts on real I/O, so wait for its call rather than a fixed number of turns.
  for (let round = 0; round < 50 && releases.length === 0; round++) await settle();
  assert.equal(releases.length, 1);
  first.abort();
  const two = render(fiveBlocks, "test", colors);
  const answered = await answerAll(releases);
  assert.equal(await one, "AbortError");
  assert.equal(paintedBlocks(await two), 5);
  assert.equal(answered, 3);
  assert.deepEqual(lexed.sort(), ["a", "b", "c", "d", "e"]);
});

function heldHighlighter() {
  const calls = [];
  const held = [];
  const highlight = (codes, signal) => {
    calls.push(...codes);
    return new Promise((resolve, reject) => held.push({ codes, signal, resolve, reject }));
  };
  const answer = () => {
    for (const { codes, signal, resolve } of held.splice(0)) {
      resolve(codes.map((code) => (signal?.aborted ? [] : [{ type: "keyword", start: 0, end: code.length }])));
    }
  };
  const fail = () => {
    for (const { reject } of held.splice(0)) reject(new Error("lexer crashed"));
  };
  return { highlight, calls, answer, fail };
}

const oneBlock = "```js\nconst a = 1;\n```\n";

test("a render that needs a code another render is waiting for does not send it again", async () => {
  const held = heldHighlighter();
  const render = createRenderer({ highlight: held.highlight });
  const one = render(oneBlock, "test", colors);
  const two = render(oneBlock, "test", colors);
  await settle();
  held.answer();
  const pages = await Promise.all([one, two]);
  assert.deepEqual(held.calls, ["const a = 1;"]);
  for (const page of pages) assert.match(page, /<span class="t-keyword">const a = 1;<\/span>/);
});

test("a shared call that fails leaves every render waiting for it unpainted, and nothing is cached", async () => {
  const held = heldHighlighter();
  const render = createRenderer({ highlight: held.highlight });
  const one = render(oneBlock, "test", colors);
  const two = render(oneBlock, "test", colors);
  await settle();
  held.fail();
  for (const page of await Promise.all([one, two])) {
    assert.match(page, /<code class="language-js">const a = 1;\n<\/code>/);
  }
  assert.deepEqual(held.calls, ["const a = 1;"]);
  const three = render(oneBlock, "test", colors);
  await settle();
  held.fail();
  await three;
  assert.deepEqual(held.calls, ["const a = 1;", "const a = 1;"]);
});

test("a render that aborts does not stop the highlighting a live render joined", async () => {
  const held = heldHighlighter();
  const render = createRenderer({ highlight: held.highlight });
  const first = new AbortController();
  const one = render(oneBlock, "test", colors, { signal: first.signal }).then(
    () => "rendered",
    (error) => error.name,
  );
  const two = render(oneBlock, "test", colors);
  await settle();
  first.abort();
  held.answer();
  await settle();
  held.answer();
  assert.equal(await one, "AbortError");
  assert.match(await two, /<span class="t-keyword">const a = 1;<\/span>/);
});
