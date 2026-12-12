// Runs one build's two hidden windows (createHighlighter, createDiagrams) through the frozen fake window on a
// virtual clock, and writes every effect in order to the file named by the third argument.
// Usage: node windows-trace.js <build root> <adapter> <output file>
const fs = require("node:fs");

const { installClock, normaliser, orderFileCalls, plain, recordWindows } = require("./sandbox");

const [root, adapterPath, output] = process.argv.slice(2);
const clock = installClock();
const trace = [];
let step = "start";
const record = (...event) => trace.push({ step, event: [clock.now(), ...event] });

const { hidden, userData } = require("./fake-electron");
const realUserData = fs.realpathSync(userData);
orderFileCalls(record, (target) => target.startsWith(userData) || target.startsWith(realUserData));
const { BrowserWindow } = require("@zenbu-labs/pixel/electron");
const api = require(adapterPath)(root);
const { createDiagrams, createHighlighter, canonicalScript } = api.windows();
recordWindows(hidden, BrowserWindow, record, canonicalScript);
process.on("unhandledRejection", (error) => record("unhandled rejection", String(error)));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NEVER = () => new Promise(() => {});
const spansOf = (code) => [
  { type: code.startsWith("a") ? "keyword" : "string", start: 0, end: Math.min(1, code.length) },
];
const defaultLex = async (code) => spansOf(code);
const defaultDraw = async (code) => `<svg xmlns="http://www.w3.org/2000/svg"><text>${code.length}</text></svg>`;

function setUp({ startUp = null, gate = null, lex = defaultLex, draw = defaultDraw } = {}) {
  hidden.startUp = startUp;
  hidden.gate = gate;
  hidden.lex = lex;
  hidden.draw = draw;
}

// Names the step, lets act set the fakes up and make its windows, then starts every call act lists at once and runs
// the clock until all have answered, recording each answer.
async function scenario(name, act) {
  step = name;
  const answers = act().map(([label, call]) =>
    call().then(
      (value) => record("answer", label, plain(value)),
      (error) => record("rejected", label, String(error)),
    ),
  );
  await clock.until(Promise.all(answers), 600_000);
  await clock.idle(600_000);
}

const long = (letter, length) => letter.repeat(length);

async function highlighter() {
  let slow;
  await scenario("highlighter: slow start, three calls at once", () => {
    setUp({ startUp: () => wait(8000), gate: () => wait(3000) });
    slow = createHighlighter();
    return [
      ["two codes", () => slow(["a = 1", "b = 2", "a = 1"])],
      ["two long codes", () => slow([long("c", 60_000), long("d", 60_000)])],
      ["one code over the limit", () => slow([long("e", 100_001), "a"])],
    ];
  });
  await scenario("highlighter: the same codes again", () => [["same codes", () => slow(["a = 1", "b = 2"])]]);
  await scenario("highlighter: a call that fails once", () => {
    let failures = 1;
    setUp({
      lex: async (code) => {
        if (code === "fails" && failures-- > 0) throw new Error("device lost");
        return spansOf(code);
      },
    });
    return [["fails", () => slow(["fails", "a"])]];
  });
  await scenario("highlighter: an answer of the wrong shape", () => {
    setUp({ lex: async () => [{ type: "Bad", start: 0, end: 1 }] });
    return [["bad", () => slow(["a bad"])]];
  });

  let hanging;
  await scenario("highlighter: a call that hangs", () => {
    setUp({ gate: (script) => (script.includes("hang") ? NEVER() : null) });
    hanging = createHighlighter();
    return [
      ["hang", () => hanging(["hang", "a"])],
      ["after it", () => hanging(["b"])],
    ];
  });
  await scenario("highlighter: the code that hung, asked again", () => [["hang again", () => hanging(["hang", "c"])]]);
  await scenario("highlighter: an aborted signal", () => {
    const aborted = new AbortController();
    aborted.abort();
    return [["aborted", () => hanging(["d"], aborted.signal)]];
  });

  let neverStarts;
  await scenario("highlighter: a start that never ends", () => {
    setUp({ startUp: NEVER });
    neverStarts = createHighlighter();
    neverStarts.start();
    return [
      ["first", () => neverStarts(["a"])],
      ["second", () => neverStarts(["b"])],
    ];
  });
  await scenario("highlighter: turned off", () => [["after off", () => neverStarts(["c"])]]);
  await scenario("highlighter: started after it was turned off", () => {
    neverStarts.start();
    return [];
  });
  await scenario("highlighter: started early, then called", () => {
    setUp({ startUp: () => wait(500) });
    const early = createHighlighter();
    early.start();
    early.start();
    return [["early", () => early(["a", "b"])]];
  });
}

async function diagrams() {
  let slow;
  await scenario("diagrams: slow start, calls at once", () => {
    setUp({ startUp: () => wait(12_000), draw: async (code) => (await wait(3000), defaultDraw(code)) });
    slow = createDiagrams();
    return [
      ["A dark", () => slow("graph A", "dark")],
      ["B light", () => slow("graph B", "light")],
      ["A dark again", () => slow("graph A", "dark")],
      ["over the limit", () => slow(long("x", 50_001), "dark")],
    ];
  });
  await scenario("diagrams: a draw that fails once", () => {
    let failures = 1;
    setUp({
      draw: async (code) => {
        if (failures-- > 0) throw new Error("device lost");
        return defaultDraw(code);
      },
    });
    return [["fails", () => slow("graph F", "dark")]];
  });
  await scenario("diagrams: an answer that is not a string", () => {
    setUp({ draw: async () => 42 });
    return [["number", () => slow("graph N", "dark")]];
  });

  let hanging;
  await scenario("diagrams: a draw that hangs", () => {
    setUp({ draw: async (code) => (code === "hang" ? NEVER() : defaultDraw(code)) });
    hanging = createDiagrams();
    return [
      ["hang", () => hanging("hang", "dark")],
      ["after it", () => hanging("graph B", "dark")],
    ];
  });
  await scenario("diagrams: the diagram that hung, asked again", () => [
    ["hang light", () => hanging("hang", "light")],
  ]);

  let neverStarts;
  await scenario("diagrams: a start that never ends", () => {
    setUp({ startUp: NEVER });
    neverStarts = createDiagrams();
    neverStarts.start();
    return [
      ["first", () => neverStarts("graph A", "dark")],
      ["second", () => neverStarts("graph B", "dark")],
    ];
  });
  await scenario("diagrams: turned off", () => [["after off", () => neverStarts("graph C", "dark")]]);
  await scenario("diagrams: started early, then called", () => {
    setUp({ startUp: () => wait(500) });
    const early = createDiagrams();
    early.start();
    return [["early", () => early("graph E", "light")]];
  });
}

async function main() {
  await highlighter();
  await diagrams();
  const normal = normaliser({ userData, build: root });
  fs.writeFileSync(output, JSON.stringify(normal(trace)));
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(1);
});
