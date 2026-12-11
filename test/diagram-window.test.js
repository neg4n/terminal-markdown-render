const assert = require("node:assert/strict");
const fs = require("node:fs");
const { mock, test } = require("node:test");

const { hidden, settle } = require("./fake-electron");
const { createDiagrams } = require("../dist/diagrams.js");

const NEVER = () => new Promise(() => {});

// Mocks setTimeout for the test, so the window's delays and the time limits run on a clock the test moves; makes
// the window take `startUp` ms to load and draw with `draw`; and records the lines written to stderr.
function slowWindow(t, { startUp = 0, draw = async (code) => `<svg>${code}</svg>` } = {}) {
  mock.timers.enable({ apis: ["setTimeout"] });
  hidden.startUp = startUp ? () => wait(startUp) : null;
  hidden.draw = draw;
  const writeSync = fs.writeSync;
  const lines = [];
  mock.method(fs, "writeSync", (fd, text, ...rest) => (fd === 2 ? lines.push(text) : writeSync(fd, text, ...rest)));
  t.after(() => {
    hidden.startUp = null;
    hidden.gate = null;
    hidden.draw = async (code) => `<svg>${code}</svg>`;
    mock.timers.reset();
    mock.restoreAll();
  });
  return lines;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

const drawScripts = () => hidden.scripts.filter((script) => script.includes("mermaid.render("));

test("a window that takes 12 seconds to start draws its first diagram", async (t) => {
  const lines = slowWindow(t, { startUp: 12_000, draw: async (code) => (await wait(3000), `<svg>${code}</svg>`) });
  const diagram = createDiagrams();
  assert.deepEqual(await timed(diagram("A", "dark")), { value: "<svg>A</svg>", seconds: 15 });
  assert.deepEqual(await timed(diagram("B", "dark")), { value: "<svg>B</svg>", seconds: 3 });
  assert.deepEqual(lines, []);
});

test("a draw that fails is tried once more in a fresh window", async (t) => {
  let failures = 1;
  const lines = slowWindow(t, {
    draw: async (code) => {
      if (failures-- > 0) throw new Error("device lost");
      return `<svg>${code}</svg>`;
    },
  });
  const firstWindow = hidden.windows.length;
  assert.equal((await timed(createDiagrams()("A", "dark"))).value, "<svg>A</svg>");
  assert.deepEqual(
    hidden.windows.slice(firstWindow).map((window) => window.isDestroyed()),
    [true, false],
  );
  assert.deepEqual(lines, []);
});

test("a draw that times out is not tried again, and the next diagram draws in a fresh window", async (t) => {
  const lines = slowWindow(t, { draw: async (code) => (code === "hang" ? NEVER() : `<svg>${code}</svg>`) });
  const firstWindow = hidden.windows.length;
  const firstScript = drawScripts().length;
  const diagram = createDiagrams();
  assert.deepEqual(await timed(diagram("hang", "dark")), { value: null, seconds: 10 });
  assert.equal((await timed(diagram("B", "dark"))).value, "<svg>B</svg>");
  assert.deepEqual(await timed(diagram("hang", "light")), { value: null, seconds: 0 });
  assert.equal(drawScripts().length - firstScript, 2);
  assert.deepEqual(
    hidden.windows.slice(firstWindow).map((window) => window.isDestroyed()),
    [true, false],
  );
  assert.deepEqual(lines, ["terminal-markdown-render: a Mermaid diagram timed out: drawing a diagram took over 10 seconds\n"]);
});

test("a window that does not start within 15 seconds turns diagrams off", async (t) => {
  const lines = slowWindow(t);
  hidden.startUp = NEVER;
  const firstWindow = hidden.windows.length;
  const diagram = createDiagrams();
  assert.deepEqual(await timed(diagram("A", "dark")), { value: null, seconds: 15 });
  assert.deepEqual(await timed(diagram("B", "dark")), { value: null, seconds: 0 });
  assert.equal(hidden.windows.length - firstWindow, 1);
  assert.deepEqual(lines, [
    "terminal-markdown-render: Mermaid diagrams are off: starting the diagram window took over 15 seconds\n",
  ]);
});

test("draws never run at the same time", async (t) => {
  slowWindow(t, { draw: async (code) => (code === "hang" ? NEVER() : `<svg>${code}</svg>`) });
  let most = 0;
  hidden.gate = () => {
    const running = hidden.windows.filter((window) => !window.isDestroyed()).map((window) => window.pending.size);
    most = Math.max(most, running.reduce((total, size) => total + size, 0));
    return wait(1000);
  };
  const diagram = createDiagrams();
  const { value } = await timed(Promise.all(["A", "hang", "B", "C"].map((code) => diagram(code, "dark"))));
  assert.deepEqual(value, ["<svg>A</svg>", null, "<svg>B</svg>", "<svg>C</svg>"]);
  assert.equal(most, 1);
});
