// Loads modules of dist/ with fake "@zenbu-labs/pixel" modules in place of Electron. Each test file runs in a
// process of its own, so replacing the module loader here affects only the file that requires this one.
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

// The hidden windows the highlighter and the diagrams open. A window's executeJavaScript evaluates the script
// highlight.ts builds, with `lex` from `hidden.lex`, and answers the script diagrams.ts builds with what
// `hidden.draw` gives for the diagram's code. When `hidden.gate` is set, a call waits for the promise it returns.
// When `hidden.startUp` is set, loading the gpu-lexer bundle, with its first lex, or the Mermaid bundle waits for
// the promise it returns.
const hidden = {
  windows: [],
  // The scripts of the calls each window was given, in order.
  scripts: [],
  lex: async (code) => [{ type: "keyword", start: 0, end: Math.min(1, code.length) }],
  draw: async (code) => `<svg>${code}</svg>`,
  gate: null,
  startUp: null,
};

const MERMAID_CODE = /mermaid\.render\("[^"]*", ("(?:[^"\\]|\\.)*")\)/;

class BrowserWindow {
  constructor() {
    this.destroyed = false;
    this.pending = new Set();
    hidden.windows.push(this);
    this.webContents = {
      executeJavaScript: (script) => this.run(script),
      session: { webRequest: { onBeforeRequest() {} } },
    };
  }
  async loadFile() {}
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    for (const reject of this.pending) reject(new Error("window destroyed"));
    this.pending.clear();
  }
  run(script) {
    // The gpu-lexer bundle, or the check that the Mermaid bundle loaded.
    if (script.startsWith("import(") || script.startsWith("typeof mermaid")) {
      return this.pend(() => Promise.resolve(hidden.startUp?.()).then(() => true));
    }
    hidden.scripts.push(script);
    const diagram = MERMAID_CODE.exec(script);
    const answer = diagram
      ? () => hidden.draw(JSON.parse(diagram[1]))
      : () => new Function("lex", `return ${script}`)(hidden.lex);
    return this.pend(() => Promise.resolve(hidden.gate?.(script)).then(answer));
  }
  // Runs work, rejecting when the window is destroyed first.
  pend(work) {
    return new Promise((resolve, reject) => {
      this.pending.add(reject);
      const settle = (done) => (value) => {
        this.pending.delete(reject);
        done(value);
      };
      Promise.resolve().then(work).then(settle(resolve), settle(reject));
    });
  }
}

const userData = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-test-"));
// What the app registers with the fake pixel modules.
const registered = { handler: null };
const rgba = [0, 0, 0, 255];
const fakes = {
  "@zenbu-labs/pixel": {
    createRoot: () => ({
      info: { colors: {} },
      stop() {},
      setTitle() {},
      loadURL: () => ({ webContents: { on() {}, getURL: () => "" }, onChange() {}, reload() {} }),
    }),
    makeTheme: () => new Proxy({}, { get: () => rgba }),
  },
  "@zenbu-labs/pixel/electron": {
    app: { getPath: () => userData },
    BrowserWindow,
    clipboard: {},
    nativeTheme: {},
    net: {},
    shell: {},
    protocol: {
      handle: (_scheme, handler) => {
        registered.handler = handler;
      },
    },
  },
};

const load = Module._load;
Module._load = function (request, ...rest) {
  return fakes[request] ?? load.call(this, request, ...rest);
};

// Lets every promise and I/O callback that is ready run, so a test can see where a render waits.
async function settle(rounds = 40) {
  for (let round = 0; round < rounds; round++) await new Promise((resolve) => setImmediate(resolve));
}

// Answers the calls held by a gate, one at a time, until no call is waiting.
async function answerAll(releases) {
  let answered = 0;
  for (;;) {
    await settle();
    if (answered === releases.length) return answered;
    releases[answered++]();
  }
}

// A gate that holds every call until the test answers it.
function holdCalls() {
  const releases = [];
  hidden.gate = () => new Promise((release) => releases.push(release));
  return releases;
}

module.exports = { hidden, registered, userData, settle, answerAll, holdCalls };
