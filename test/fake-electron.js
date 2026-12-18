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

const terminals = new Map();
const exits = [];

function terminal() {
  const view = {
    loading: false,
    parsed: false,
    held: [],
    destroyedFor: null,
    answer: () => null,
    listeners: new Map(),
    onKey: null,
  };
  const listenersOf = (event) => view.listeners.get(event) ?? [];
  const startNavigation = () => {
    view.loading = true;
    view.parsed = false;
    for (const listener of listenersOf("did-start-navigation")) listener({ isMainFrame: true, isSameDocument: false });
  };
  const runScript = (script) => {
    pane.scripts.push(script);
    if (view.destroyedFor === "executeJavaScript") throw new Error("object has been destroyed");
    try {
      return Promise.resolve(view.answer(script));
    } catch (error) {
      return Promise.reject(error);
    }
  };
  const pane = {
    url: "",
    reloads: 0,
    scripts: [],
    stops: 0,
    endsOnStop: false,
    stopped: null,
    resizes: 0,
    entries: [],
    active: -1,
    traversals: [],
    answerWith(answer) {
      view.answer = answer;
    },
    // The document is parsed and its images are still loading.
    parse(url) {
      pane.url = url;
      view.parsed = true;
      for (const listener of listenersOf("dom-ready")) listener();
    },
    finishLoad(url) {
      if (!view.parsed || pane.url !== url) pane.parse(url);
      for (const listener of listenersOf("did-finish-load")) listener();
      view.loading = false;
      view.parsed = false;
      for (const run of view.held.splice(0)) run();
    },
    reportUrl(url) {
      pane.url = url;
      startNavigation();
      for (const listener of listenersOf("change")) listener({ url });
    },
    willNavigate(url) {
      let prevented = false;
      const event = {
        url,
        preventDefault() {
          prevented = true;
        },
      };
      for (const listener of listenersOf("will-navigate")) listener(event);
      if (!prevented) startNavigation();
      return !prevented;
    },
    input(type) {
      for (const listener of listenersOf("input-event")) listener({}, { type });
    },
    key(key, mods = {}, kind = "press") {
      return view.onKey?.({ key, kind, mods: { shift: false, alt: false, ctrl: false, super: false, ...mods } });
    },
    // Chromium raises will-navigate only when a link leaves the document.
    follow(url) {
      const inPage = withoutFragment(url) === withoutFragment(pane.url);
      if (!inPage && !pane.willNavigate(url)) return false;
      pane.entries = [...pane.entries.slice(0, pane.active + 1), url];
      pane.active += 1;
      pane.arrive(url);
      return true;
    },
    // A traversal raises no will-navigate.
    arrive(url) {
      if (withoutFragment(url) !== withoutFragment(pane.url)) return pane.reportUrl(url);
      pane.url = url;
      for (const listener of listenersOf("did-navigate-in-page")) listener({}, url, true);
      for (const listener of listenersOf("change")) listener({ url });
    },
    // What pixel's presenter received, through whatever took over the paint listeners.
    presented: [],
    paint(event) {
      for (const listener of listenersOf("paint")) listener(event, { x: 0, y: 0, width: 1, height: 1 }, {});
    },
    async destroyedFor(method, run) {
      view.destroyedFor = method;
      try {
        await run();
      } finally {
        view.destroyedFor = null;
      }
    },
  };
  return { pane, view, listenersOf, startNavigation, runScript };
}

const withoutFragment = (url) => url.replace(/#.*/, "");

const inherited = terminal();
const pane = inherited.pane;

function createRoot(options = {}) {
  const { pane, view, listenersOf, startNavigation, runScript } = options.tty === undefined ? inherited : terminal();
  if (options.tty !== undefined) terminals.set(options.tty, pane);
  pane.sessionEnv = options.sessionEnv;
  const root = {
    info: { colors: {} },
    stop(code = 0) {
      pane.stops += 1;
      // Many tests quit the one inherited preview again and again in one process, so it ends only when a test asks.
      if (options.tty === undefined && !pane.endsOnStop) return;
      if (pane.stopped !== null) return;
      pane.stopped = code;
      if (options.onExit) options.onExit(code);
      else electron.app.exit(code);
    },
    setTitle() {},
    nudgeResize() {
      pane.resizes += 1;
    },
    loadURL: (url) => {
      view.onKey = options.onKey;
      pane.url = url;
      pane.entries = [url];
      pane.active = 0;
      view.listeners.set("paint", [...listenersOf("paint"), (event) => pane.presented.push(event)]);
      return {
        webContents: {
          on(event, listener) {
            view.listeners.set(event, [...listenersOf(event), listener]);
          },
          listeners: (event) => [...listenersOf(event)],
          removeAllListeners(event) {
            view.listeners.delete(event);
          },
          getURL: () => pane.url,
          navigationHistory: {
            getActiveIndex: () => pane.active,
            length: () => pane.entries.length,
            getAllEntries: () => pane.entries.map((url) => ({ url, title: "" })),
            goToIndex(index) {
              if (index < 0 || index >= pane.entries.length) return;
              pane.traversals.push(index);
              pane.active = index;
              pane.arrive(pane.entries[index]);
            },
          },
          isLoading: () => {
            if (view.destroyedFor === "isLoading") throw new Error("object has been destroyed");
            return view.loading;
          },
          // Electron holds a call made while the page loads until the page has stopped loading.
          executeJavaScript: (script) => {
            if (!view.loading || !view.parsed) return runScript(script);
            return new Promise((resolve) => view.held.push(() => resolve(Promise.resolve().then(() => runScript(script)))));
          },
          mainFrame: { executeJavaScript: runScript },
        },
        onChange(listener) {
          view.listeners.set("change", [...listenersOf("change"), listener]);
        },
        reload() {
          pane.reloads += 1;
          startNavigation();
        },
      };
    },
  };
  pane.press = (key, mods = {}) =>
    options.onKey?.({ kind: "press", key, mods: { shift: false, ctrl: false, alt: false, super: false, ...mods } });
  pane.changeColors = (colors) => {
    root.info.colors = colors;
    options.onColors?.(colors);
  };
  // As pixel does for every root drawn into a terminal device it opened itself.
  if (options.tty !== undefined) {
    process.on("SIGWINCH", () => {
      if (pane.stopped === null) root.nudgeResize();
    });
  }
  return root;
}

const rgba = [0, 0, 0, 255];
const electron = {
  app: {
    getPath: () => userData,
    exit: (code) => exits.push(code),
  },
  BrowserWindow,
  clipboard: {},
  nativeTheme: {},
  net: {},
  shell: {},
  screen: {
    getAllDisplays: () => [{ scaleFactor: 2 }],
    getDisplayMatching: () => ({ scaleFactor: 2 }),
  },
  protocol: {
    handle: (_scheme, handler) => {
      registered.handler = handler;
    },
  },
};
const fakes = {
  "@zenbu-labs/pixel": {
    createRoot,
    makeTheme: (colors) => new Proxy({}, { get: (_theme, key) => (key === "bg" && colors.background) || rgba }),
  },
  "@zenbu-labs/pixel/electron": electron,
};

const load = Module._load;
Module._load = function (request, ...rest) {
  return fakes[request] ?? load.call(this, request, ...rest);
};

// A file read finishes on the thread pool after a number of turns that depends on the machine,
// so the turns are counted only while none is in flight.
const reading = () => process.getActiveResourcesInfo().some((kind) => kind.startsWith("FSReq"));

async function settle(rounds = 40) {
  for (let quiet = 0; quiet < rounds; quiet = reading() ? 0 : quiet + 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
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

module.exports = {
  hidden,
  registered,
  pane,
  terminals,
  exits,
  nativeTheme: electron.nativeTheme,
  userData,
  settle,
  answerAll,
  holdCalls,
  withoutSyncServer,
};
