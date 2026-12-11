const assert = require("node:assert/strict");
const fs = require("node:fs");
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

const NEVER = () => new Promise(() => {});

// Mocks setTimeout for the test, so the hidden window's delays and the highlighter's time limits run on a clock the
// test moves; makes the window take `startUp` ms to load and `call` ms per call, or never answer for NEVER; and
// records the lines written to stderr.
function slowWindow(t, { startUp = 0, call }) {
  mock.timers.enable({ apis: ["setTimeout"] });
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // A wait of 0 ms would still take a tick of the mocked clock, a second here.
  hidden.startUp = startUp ? () => wait(startUp) : null;
  hidden.gate = call === NEVER ? NEVER : call ? () => wait(call) : null;
  const writeSync = fs.writeSync;
  const lines = [];
  mock.method(fs, "writeSync", (fd, text, ...rest) => (fd === 2 ? lines.push(text) : writeSync(fd, text, ...rest)));
  t.after(() => {
    hidden.startUp = null;
    hidden.gate = null;
    mock.timers.reset();
    mock.restoreAll();
  });
  return lines;
}

// Moves the clock a second at a time until the promise settles, and returns its value and the seconds it took.
async function timed(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let seconds = 0; seconds <= 600; seconds++) {
    await settle();
    if (settled) return { value: await promise, seconds };
    mock.timers.tick(1000);
  }
  throw new Error("still waiting after 600 seconds");
}

const fourCalls = ["a", "b", "c", "d"].map((letter) => letter.repeat(60_000));
const TIMED_OUT = "terminal-markdown-render: code highlighting timed out: lexing took over 10 seconds\n";

test("a lexer that takes 8 seconds to start and 3 seconds a call highlights every call", async (t) => {
  const lines = slowWindow(t, { startUp: 8000, call: 3000 });
  const firstWindow = hidden.windows.length;
  const firstScript = hidden.scripts.length;
  const { value, seconds } = await timed(createHighlighter()(fourCalls));
  assert.deepEqual(value, fourCalls.map(spansOf));
  assert.equal(seconds, 8 + 4 * 3);
  assert.equal(hidden.windows.length - firstWindow, 1);
  assert.equal(hidden.scripts.length - firstScript, 4);
  assert.deepEqual(lines, []);
});

test("a lexer that never answers gives the page after one call and its retry, and says so", async (t) => {
  const lines = slowWindow(t, { call: NEVER });
  const firstWindow = hidden.windows.length;
  const firstScript = hidden.scripts.length;
  const { value, seconds } = await timed(createHighlighter()(fourCalls));
  assert.deepEqual(value, [[], [], [], []]);
  assert.equal(seconds, 2 * 10);
  assert.equal(hidden.scripts.length - firstScript, 2);
  assert.deepEqual(
    hidden.windows.slice(firstWindow).map((window) => window.isDestroyed()),
    [true, true],
  );
  assert.deepEqual(lines, [TIMED_OUT]);
});

test("a timed-out call's retry and the next render's call never run at the same time", async (t) => {
  slowWindow(t, { call: NEVER });
  let most = 0;
  hidden.gate = () => {
    const running = hidden.windows.filter((window) => !window.isDestroyed()).map((window) => window.pending.size);
    most = Math.max(most, running.reduce((total, size) => total + size, 0));
    return NEVER();
  };
  const highlight = createHighlighter();
  await timed(Promise.all([highlight(["a"]), highlight(["b"])]));
  assert.equal(most, 1);
});

// The window never answers for a code that starts with "hang".
const hangs = (script) => (script.includes('"hang') ? NEVER() : undefined);

test("a code whose call timed out is not sent again, and the other codes are still highlighted", async (t) => {
  const lines = slowWindow(t, { call: 0 });
  hidden.gate = hangs;
  const highlight = createHighlighter();
  for (let save = 0; save < 3; save++) {
    const sent = hidden.scripts.length;
    const { value, seconds } = await timed(highlight(["hang"]));
    assert.deepEqual(value, [[]]);
    assert.equal(hidden.scripts.length - sent, save === 0 ? 2 : 0);
    assert.equal(seconds, save === 0 ? 20 : 0);
  }
  const { value, seconds } = await timed(highlight(["hang", "a"]));
  assert.deepEqual(value, [[], keyword]);
  assert.equal(seconds, 0);
  assert.deepEqual(lines, [TIMED_OUT]);
});

test("calls that time out again and again leave highlighting on", async (t) => {
  const lines = slowWindow(t, { call: 0 });
  hidden.gate = hangs;
  const highlight = createHighlighter();
  for (const code of ["hang1", "hang2", "hang3"]) await timed(highlight([code]));
  assert.deepEqual((await timed(highlight(["a"]))).value, [keyword]);
  assert.deepEqual(lines, [TIMED_OUT, TIMED_OUT, TIMED_OUT]);
});

test("a call that times out sends none of the calls after it in the same render", async (t) => {
  slowWindow(t, { call: 0 });
  hidden.gate = hangs;
  const highlight = createHighlighter();
  const hang = `hang${"x".repeat(60_000)}`;
  const sent = hidden.scripts.length;
  const { value } = await timed(highlight([hang, "a".repeat(60_000)]));
  assert.deepEqual(value, [[], []]);
  assert.equal(hidden.scripts.length - sent, 2);
  assert.deepEqual((await timed(highlight(["a".repeat(60_000)]))).value, [keyword]);
});

const OFF = "terminal-markdown-render: code highlighting is off: starting the lexer took over 15 seconds\n";

test("a lexer that does not start within 15 seconds turns highlighting off at once", async (t) => {
  const lines = slowWindow(t, { call: 0 });
  hidden.startUp = NEVER;
  const firstWindow = hidden.windows.length;
  const highlight = createHighlighter();
  assert.deepEqual(await timed(highlight(["a"])), { value: [[]], seconds: 15 });
  assert.deepEqual(await timed(highlight(["b"])), { value: [[]], seconds: 0 });
  assert.equal(hidden.windows.length - firstWindow, 1);
  assert.deepEqual(lines, [OFF]);
});

test("a lexer that fails to start is replaced, and the call tried once more", async (t) => {
  const lines = slowWindow(t, { call: 0 });
  let starts = 0;
  hidden.startUp = () => (starts++ === 0 ? Promise.reject(new Error("no WebGPU adapter")) : Promise.resolve());
  assert.deepEqual((await timed(createHighlighter()(["a"]))).value, [keyword]);
  assert.equal(starts, 2);
  assert.deepEqual(lines, []);
});
