const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");

const defaultLex = async (code) => [{ type: "keyword", start: 0, end: Math.min(1, code.length) }];
const defaultDraw = async (code) => `<svg>${code}</svg>`;
const behaviour = { lex: defaultLex, draw: defaultDraw, answerAfter: null, startUpAfter: null };

const hidden = {
  windows: [],
  scriptsRun: [],
  defaultLex,
  lexWith(lex) {
    const previous = behaviour.lex;
    behaviour.lex = lex;
    return () => {
      behaviour.lex = previous;
    };
  },
  drawWith(draw) {
    const previous = behaviour.draw;
    behaviour.draw = draw;
    return () => {
      behaviour.draw = previous;
    };
  },
  startUpAfter(wait) {
    behaviour.startUpAfter = wait;
  },
  answerAfter(wait) {
    behaviour.answerAfter = wait;
  },
  reset() {
    Object.assign(behaviour, { lex: defaultLex, draw: defaultDraw, answerAfter: null, startUpAfter: null });
  },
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
    if (script.startsWith("import(") || script.startsWith("typeof mermaid")) {
      return this.pend(() => Promise.resolve(behaviour.startUpAfter?.()).then(() => true));
    }
    hidden.scriptsRun.push(script);
    const diagram = MERMAID_CODE.exec(script);
    const answer = diagram
      ? () => behaviour.draw(JSON.parse(diagram[1]))
      : () => new Function("lex", `return ${script}`)(behaviour.lex);
    return this.pend(() => Promise.resolve(behaviour.answerAfter?.(script)).then(answer));
  }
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
const registered = { handler: null };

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

async function settle(rounds = 40) {
  for (let round = 0; round < rounds; round++) await new Promise((resolve) => setImmediate(resolve));
}

async function answerAll(releases) {
  let answered = 0;
  for (;;) {
    await settle();
    if (answered === releases.length) return answered;
    releases[answered++]();
  }
}

function withoutSyncServer() {
  process.env.XDG_STATE_HOME = "/dev/null";
}

function holdCalls() {
  const releases = [];
  hidden.answerAfter(() => new Promise((release) => releases.push(release)));
  return releases;
}

module.exports = { hidden, registered, pane, userData, settle, answerAll, holdCalls, withoutSyncServer };
