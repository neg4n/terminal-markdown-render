const test = require("node:test");
const assert = require("node:assert/strict");

const { queueCalls, retryOnce, TimedOut, timeLimit } = require("../dist/queue.js");

const TIME_LIMIT = 50;
const SPANS = [{ type: "keyword", start: 0, end: 3 }];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A queue of highlighter calls, as the highlighter sets it up.
function lexQueue(lex) {
  return queueCalls({ run: lex, lengthOf: (code) => code.length, maxLength: 50, fallback: [] });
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

test("a call that never answers within its time limit rejects, and the next call still runs", async () => {
  let timeouts = 0;
  const highlight = lexQueue((code) =>
    timeLimit(() => (code === "hang" ? new Promise(() => {}) : Promise.resolve(SPANS)), TIME_LIMIT, () => timeouts++, "lexing"),
  );
  const hung = highlight("hang");
  const next = highlight("fine");
  await assert.rejects(hung, (error) => error instanceof TimedOut && error.message === "lexing took over 0.05 seconds");
  assert.equal(timeouts, 1);
  assert.deepEqual(await next, SPANS);
  assert.equal(timeouts, 1);
});

test("a call whose timeout handler throws still rejects, and the next call still runs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const destroy = () => {
    throw new Error("the window is already destroyed");
  };
  const call = lexQueue((code) =>
    timeLimit(() => (code === "hang" ? new Promise(() => {}) : Promise.resolve(SPANS)), TIME_LIMIT, destroy, "lexing"),
  );
  const outcomes = [];
  call("hang").catch((error) => outcomes.push(error));
  call("abc").then((spans) => outcomes.push(spans));
  await new Promise(setImmediate);
  // The mocked clock runs the timer inside tick, so the handler's error comes out here.
  assert.throws(() => t.mock.timers.tick(TIME_LIMIT), /already destroyed/);
  await new Promise(setImmediate);
  assert.equal(outcomes.length, 2);
  assert.ok(outcomes[0] instanceof TimedOut);
  assert.deepEqual(outcomes[1], SPANS);
});

test("an answer after the time limit is dropped", async () => {
  const slow = async () => {
    await sleep(TIME_LIMIT * 3);
    return SPANS;
  };
  await assert.rejects(timeLimit(slow, TIME_LIMIT, () => {}, "lexing"), TimedOut);
});

test("a call that is retried after its time limit runs its retry before the next call", async () => {
  const events = [];
  let attempts = 0;
  const highlight = lexQueue((code) =>
    retryOnce(
      () =>
        timeLimit(
          async () => {
            attempts += 1;
            events.push(`start ${code}`);
            if (code === "hang" && attempts === 1) await new Promise(() => {});
            events.push(`end ${code}`);
            return SPANS;
          },
          TIME_LIMIT,
          () => events.push("timeout"),
          "lexing",
        ),
      () => events.push("discard"),
    ),
  );
  await Promise.all([highlight("hang"), highlight("next")]);
  assert.deepEqual(events, ["start hang", "timeout", "discard", "start hang", "end hang", "start next", "end next"]);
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
      return `<svg>${code}</svg>`;
    },
    lengthOf: ({ code }) => code.length,
    maxLength: 50,
    fallback: null,
  });
  assert.equal(await render({ code: "x".repeat(51), scheme: "dark" }), null);
  assert.equal(await render({ code: "a", scheme: "light" }), "<svg>a</svg>");
  assert.deepEqual(seen, ["light"]);
});

// A worker that fails its first `failures` calls, as a window that lost its GPU device does until replaced.
function flakyWorker(failures) {
  const events = [];
  let calls = 0;
  const attempt = async () => {
    calls += 1;
    events.push(`attempt ${calls}`);
    if (calls <= failures) throw new Error(`failure ${calls}`);
    return "spans";
  };
  const discard = () => events.push("discard");
  return { attempt, discard, events };
}

test("retryOnce replaces a failed worker and tries again once", async () => {
  const flaky = flakyWorker(1);
  assert.equal(await retryOnce(flaky.attempt, flaky.discard), "spans");
  assert.deepEqual(flaky.events, ["attempt 1", "discard", "attempt 2"]);
});

test("retryOnce passes on a second failure, and does not retry a success", async () => {
  const broken = flakyWorker(2);
  await assert.rejects(retryOnce(broken.attempt, broken.discard), /failure 2/);
  assert.deepEqual(broken.events, ["attempt 1", "discard", "attempt 2"]);
  const working = flakyWorker(0);
  assert.equal(await retryOnce(working.attempt, working.discard), "spans");
  assert.deepEqual(working.events, ["attempt 1"]);
});

test("retryOnce passes on a failure it is told not to retry", async () => {
  const flaky = flakyWorker(1);
  await assert.rejects(retryOnce(flaky.attempt, flaky.discard, () => false), /failure 1/);
  assert.deepEqual(flaky.events, ["attempt 1"]);
});

test("splitByLength keeps the order and keeps each run within the length, an over-long item alone", () => {
  const { splitByLength } = require("../dist/queue.js");
  const length = (item) => item.length;
  assert.deepEqual(splitByLength([], length, 5), []);
  assert.deepEqual(splitByLength(["aa", "bb", "c", "dddd", "eeeeeee", "f"], length, 5), [["aa", "bb", "c"], ["dddd"], ["eeeeeee"], ["f"]]);
  assert.deepEqual(splitByLength(["aaaaa", "b"], length, 5), [["aaaaa"], ["b"]]);
});
