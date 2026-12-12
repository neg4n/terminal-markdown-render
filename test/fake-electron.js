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
  constructor(options) {
    this.options = options;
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

// The pane the app loads its page into. `scripts` holds what the app evaluated in the page, and `answer` gives
// what an evaluation returns. `load` stands for the page finishing a load of url, as Electron reports it; `go` for a
// navigation to url that Electron reports only as a change of URL, such as going back in the history; `navigate`
// for one the page starts, which Electron reports to will-navigate first. `loading` is what webContents.isLoading
// gives: true from a reload, a navigation the app lets go on or a change of URL until the load finished. While
// `loadingThrows` is set, asking whether the pane is loading throws, as any call to a page Electron destroyed does.
const pane = {
  url: "",
  reloads: 0,
  loading: false,
  loadingThrows: false,
  scripts: [],
  answer: () => null,
  throws: false,
  listeners: new Map(),
  load(url) {
    pane.url = url;
    for (const listener of pane.listeners.get("did-finish-load") ?? []) listener();
    pane.loading = false;
  },
  go(url) {
    pane.url = url;
    pane.loading = true;
    for (const listener of pane.listeners.get("change") ?? []) listener({ url });
  },
  navigate(url) {
    let prevented = false;
    const event = {
      url,
      preventDefault() {
        prevented = true;
      },
    };
    for (const listener of pane.listeners.get("will-navigate") ?? []) listener(event);
    if (!prevented) pane.loading = true;
  },
};

const rgba = [0, 0, 0, 255];
const fakes = {
  "@zenbu-labs/pixel": {
    createRoot: () => ({
      info: { colors: {} },
      stop() {},
      setTitle() {},
      loadURL: (url) => {
        pane.url = url;
        return {
          webContents: {
            on(event, listener) {
              pane.listeners.set(event, [...(pane.listeners.get(event) ?? []), listener]);
            },
            getURL: () => pane.url,
            isLoading: () => {
              if (pane.loadingThrows) throw new Error("object has been destroyed");
              return pane.loading;
            },
            // Throws at once, as Electron does for a destroyed page, while `pane.throws` is set.
            executeJavaScript: (script) => {
              pane.scripts.push(script);
              if (pane.throws) throw new Error("object has been destroyed");
              try {
                return Promise.resolve(pane.answer(script));
              } catch (error) {
                return Promise.reject(error);
              }
            },
          },
          onChange(listener) {
            pane.listeners.set("change", [...(pane.listeners.get("change") ?? []), listener]);
          },
          reload() {
            pane.reloads += 1;
            pane.loading = true;
          },
        };
      },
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

module.exports = { hidden, registered, pane, userData, settle, answerAll, holdCalls };
