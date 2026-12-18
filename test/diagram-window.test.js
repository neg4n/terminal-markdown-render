const assert = require("node:assert/strict");
const { test } = require("node:test");

const { hidden } = require("./fake-electron");
const { NEVER, slowWindow, timed, wait } = require("./slow-window");
const { createDiagrams } = require("../dist/diagrams.js");

const drawScripts = () => hidden.scriptsRun.filter((script) => script.includes("mermaid.render("));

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
  hidden.startUpAfter(NEVER);
  const firstWindow = hidden.windows.length;
  const diagram = createDiagrams();
  assert.deepEqual(await timed(diagram("A", "dark")), { value: null, seconds: 15 });
  assert.deepEqual(await timed(diagram("B", "dark")), { value: null, seconds: 0 });
  assert.equal(hidden.windows.length - firstWindow, 1);
  assert.deepEqual(lines, [
    "terminal-markdown-render: Mermaid diagrams are off: starting the diagram window took over 15 seconds\n",
  ]);
});

test("diagrams turned off get a new window when a new preview starts them", async (t) => {
  const lines = slowWindow(t);
  hidden.startUpAfter(NEVER);
  const firstWindow = hidden.windows.length;
  const diagram = createDiagrams();
  assert.deepEqual(await timed(diagram("A", "dark")), { value: null, seconds: 15 });
  hidden.startUpAfter(null);
  diagram.start();
  assert.equal(hidden.windows.length - firstWindow, 2);
  assert.deepEqual(await timed(diagram("B", "dark")), { value: "<svg>B</svg>", seconds: 0 });
  assert.equal(hidden.windows.length - firstWindow, 2);
  assert.equal(lines.length, 1);
});

test("starting diagrams while their window is open changes nothing", async (t) => {
  slowWindow(t);
  const firstWindow = hidden.windows.length;
  const diagram = createDiagrams();
  diagram.start();
  diagram.start();
  assert.equal((await timed(diagram("A", "dark"))).value, "<svg>A</svg>");
  assert.equal(hidden.windows.length - firstWindow, 1);
});

test("draws never run at the same time", async (t) => {
  slowWindow(t, { draw: async (code) => (code === "hang" ? NEVER() : `<svg>${code}</svg>`) });
  let most = 0;
  hidden.answerAfter(() => {
    const running = hidden.windows.filter((window) => !window.isDestroyed()).map((window) => window.pending.size);
    most = Math.max(most, running.reduce((total, size) => total + size, 0));
    return wait(1000);
  });
  const diagram = createDiagrams();
  const { value } = await timed(Promise.all(["A", "hang", "B", "C"].map((code) => diagram(code, "dark"))));
  assert.deepEqual(value, ["<svg>A</svg>", null, "<svg>B</svg>", "<svg>C</svg>"]);
  assert.equal(most, 1);
});
