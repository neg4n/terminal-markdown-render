const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const Module = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const {
  captureStderr,
  installClock,
  normaliser,
  plain,
  recordWatchedFileCalls,
  recordWindows,
  resolveDistFrom,
  settleAsyncFileCallsInCallOrder,
  shortened,
  stubLayout,
} = require("./sandbox");

const [root, adapterPath, output, sessionName = "main"] = process.argv.slice(2);
const clock = installClock({ onTimer: (...timer) => record("timer", ...timer) });
const trace = [];
let step = "start";
const record = (...event) => trace.push({ step, event: [clock.now(), ...event] });
process.on("unhandledRejection", (error) => record("unhandled rejection", String(error)));

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmr-trace-")));
const files = {
  a: path.join(dir, "a", "main.md"),
  other: path.join(dir, "a", "other.md"),
  b: path.join(dir, "b", "main.md"),
  link: path.join(dir, "link", "current.md"),
};
for (const file of Object.values(files)) fs.mkdirSync(path.dirname(file), { recursive: true });

function documentText(name, { intro = "Intro paragraph.", extra = "" } = {}) {
  const paragraphs = Array.from({ length: 30 }, (_, index) => `Paragraph ${index + 1} of ${name}.`).join("\n\n");
  return [
    `# ${name}`,
    intro,
    "```js\nconst a = 1;\n```",
    "```mermaid\ngraph TD; A-->B\n```",
    "<details>\n<summary>More</summary>\n\nHidden text.\n\n</details>",
    extra,
    paragraphs,
    "## End",
    "A note[^1].",
    "[^1]: The note.",
  ]
    .filter((block) => block !== "")
    .join("\n\n")
    .concat("\n");
}
fs.writeFileSync(files.a, documentText("Main"));
fs.writeFileSync(files.other, "# Other\n\nSee [main](main.md).\n\n```python\ndef other(): return 1\n```\n");
fs.writeFileSync(files.b, documentText("Main", { intro: "This is B." }));
fs.symlinkSync(files.a, files.link);

resolveDistFrom(root);
const { hidden, pane, userData } = require("./fake-electron");
const realUserData = fs.realpathSync(userData);
const { BrowserWindow } = require("@zenbu-labs/pixel/electron");

const DARK = theme([0, 0, 0, 255], [220, 220, 220, 255]);
const LIGHT = theme([255, 255, 255, 255], [20, 20, 20, 255]);
function theme(bg, other) {
  return new Proxy({}, { get: (_target, key) => (key === "bg" ? bg : other) });
}
const terminal = { root: null, options: null };
let pixel = null;
let jsdom = null;
const loadModule = Module._load;
Module._load = function (request, ...rest) {
  const loaded = loadModule.call(this, request, ...rest);
  if (request === "jsdom") {
    jsdom ??= {
      ...loaded,
      JSDOM: class extends loaded.JSDOM {
        constructor(...args) {
          super(...args);
          stubLayout(this.window);
        }
      },
    };
    return jsdom;
  }
  if (request !== "@zenbu-labs/pixel") return loaded;
  pixel ??= {
    ...loaded,
    makeTheme: (colors) => (colors.light ? LIGHT : DARK),
    createRoot(options) {
      const created = loaded.createRoot(options);
      terminal.root = created;
      terminal.options = options;
      created.setTitle = (title) => record("title", title);
      const loadURL = created.loadURL;
      created.loadURL = (url, ...more) => {
        record("load url", url);
        const view = loadURL(url, ...more);
        const { getURL, isLoading, on } = view.webContents;
        let urlsReadInListener = null;
        view.webContents.on = (event, listener) =>
          on(event, (...args) => {
            urlsReadInListener = new Set();
            try {
              return listener(...args);
            } finally {
              const urls = [...urlsReadInListener];
              urlsReadInListener = null;
              if (urls.length > 0) record("pane", "getURL in listener", event, urls);
            }
          });
        view.webContents.getURL = () => {
          const url = getURL();
          if (urlsReadInListener) urlsReadInListener.add(url);
          else record("pane", "getURL", url);
          return url;
        };
        view.webContents.isLoading = () => {
          try {
            const loading = isLoading();
            record("pane", "isLoading", loading);
            return loading;
          } catch (error) {
            record("pane", "isLoading", "throws", String(error));
            throw error;
          }
        };
        const reload = view.reload;
        view.reload = () => {
          record("reload");
          reload();
        };
        return view;
      };
      return created;
    },
  };
  return pixel;
};

let connectionListener = null;
net.createServer = (listener) => {
  connectionListener = listener;
  const server = new EventEmitter();
  server.listen = () => server;
  server.close = () => server;
  return server;
};

settleAsyncFileCallsInCallOrder();
recordWatchedFileCalls(record, (target) => [dir, userData, realUserData].some((prefix) => target.startsWith(prefix)));
captureStderr(record);
const api = require(adapterPath)(root);
recordWindows(hidden, BrowserWindow, record, api.windows().canonicalScript);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ANSWER_AFTER_FIRST_PAGE_WAIT_MS = 100;
const KEYWORDS = /\b(?:const|def|return)\b/g;
hidden.lex = async (code) =>
  [...code.matchAll(KEYWORDS)].map(({ index, 0: word }) => ({ type: "keyword", start: index, end: index + word.length }));
hidden.draw = async (code) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>${code.length}</text></svg>`;
hidden.gate = () => wait(ANSWER_AFTER_FIRST_PAGE_WAIT_MS);

const { startApp, urlOf } = require("./pane-page");
const app = startApp(files.link, { watch: true });

const { watchFile, unwatchFile } = fs;
fs.watchFile = (target, options, listener) => {
  record("fs", "watchFile", String(target), plain(options));
  return watchFile(target, options, listener);
};
fs.unwatchFile = (target, listener) => {
  record("fs", "unwatchFile", String(target));
  return unwatchFile(target, listener);
};
const directoryListeners = new Map();
fs.watch = (target, options, listener) => {
  record("fs", "watch", String(target), plain(options));
  const watcher = new EventEmitter();
  watcher.close = () => {
    record("fs", "close watcher", String(target));
    if (directoryListeners.get(String(target)) === listener) directoryListeners.delete(String(target));
  };
  directoryListeners.set(String(target), listener);
  return watcher;
};

pane.scripts.push = function (script) {
  const call = api.canonicalScript(script);
  record("page call", call.call === "other" ? { call: "other", text: shortened(call.text) } : call);
  return Array.prototype.push.call(this, script);
};
const answerPage = pane.answer;
pane.answer = (script) => {
  const value = answerPage(script);
  if (typeof value?.then !== "function") {
    record("page answer", plain(api.canonicalAnswer(api.canonicalScript(script), value)));
  } else {
    value.then((late) => record("page answer, late", plain(late)));
  }
  return value;
};

const fileOf = (url) => decodeURIComponent(new URL(url).pathname);

async function show(target) {
  const response = await clock.until(app.request(target));
  record("response", response.status, response.html);
  await app.load(response.html, target);
}

function recordPage() {
  record("page", app.dom?.window.document.querySelector("main")?.innerHTML ?? null);
}

async function settle({ finishLoads = true } = {}) {
  await clock.idle();
  for (let loads = 0; finishLoads && pane.loading && loads < 5; loads++) {
    await show(fileOf(pane.url));
    await clock.idle();
  }
  recordPage();
}

function input(type) {
  for (const listener of pane.listeners.get("input-event") ?? []) listener({}, { type });
}

function save(target, text) {
  fs.writeFileSync(target, text);
  app.poll(files.link);
}

function connectEditor() {
  const socket = new EventEmitter();
  socket.writable = true;
  socket.writableLength = 0;
  socket.write = (text) => {
    record("socket write", String(text));
    return true;
  };
  socket.destroy = () => {
    if (!socket.writable) return;
    socket.writable = false;
    record("socket closed");
    socket.emit("close");
  };
  connectionListener(socket);
  return {
    send: (message) => socket.emit("data", Buffer.from(`${JSON.stringify(message)}\n`)),
  };
}

const call = (script) => api.canonicalScript(script).call;
const later = (ms, value) => wait(ms).then(() => value);

async function mainSession() {
  step = "start";
  await clock.idle();

  step = "open: the first page, then colours and the diagram as follow-ups";
  await show(files.link);
  await settle();

  step = "an editor connects and scrolls";
  const editor = connectEditor();
  editor.send({ file: files.a, line: 12 });
  await settle();
  editor.send({ file: files.b, line: 20 });
  await settle();

  step = "the reader scrolls the preview";
  app.answer = (script) => (api.canonicalScript(script).call === "topLine" ? 25 : undefined);
  for (let wheel = 0; wheel < 4; wheel++) {
    input("mouseWheel");
    await clock.runFor(20);
  }
  await settle();
  app.answer = null;

  step = "save";
  save(files.a, documentText("Main", { intro: "Intro paragraph, saved." }));
  await settle();

  step = "save a new code block: a patch, then its colours";
  save(files.a, documentText("Main", { intro: "Intro paragraph, saved.", extra: "```python\ndef f(): return 2\n```" }));
  await settle();

  step = "save raw HTML that crosses blocks: a reload";
  save(files.a, documentText("Main", { extra: "<div>\n\n*a*</b>" }));
  await settle({ finishLoads: false });

  step = "save while the page is loading";
  save(files.a, documentText("Main", { intro: "Saved while loading." }));
  await settle({ finishLoads: false });

  step = "the load finishes";
  await settle();

  step = "a directory event";
  fs.writeFileSync(files.a, documentText("Main", { intro: "Renamed over." }));
  directoryListeners.get(path.dirname(files.a))?.("rename", "main.md");
  await settle();

  step = "follow a link to another Markdown file";
  input("mouseUp");
  const other = urlOf(files.other);
  pane.navigate(other);
  pane.go(other);
  await show(files.other);
  await settle();

  step = "go back";
  const back = urlOf(files.link);
  pane.navigate(back);
  pane.go(back);
  await show(files.link);
  await settle();

  step = "the reader scrolls, then the terminal's colour scheme changes";
  app.answer = (script) => (api.canonicalScript(script).call === "topLine" ? 40 : undefined);
  input("rawKeyDown");
  await clock.runFor(10);
  terminal.root.info.colors = { light: true };
  terminal.options.onColors();
  await settle();
  app.answer = null;

  step = "the symlink is pointed at another file";
  fs.unlinkSync(files.link);
  fs.symlinkSync(files.b, files.link);
  app.poll(files.link);
  await settle();
  editor.send({ file: files.b, line: 5 });
  await settle();

  step = "the file is deleted";
  fs.unlinkSync(files.b);
  app.poll(files.link);
  await settle();

  step = "the file comes back";
  fs.writeFileSync(files.b, documentText("Main", { intro: "Back again." }));
  app.poll(files.link);
  await settle();

  step = "the pane is destroyed during a save";
  pane.throws = true;
  pane.loadingThrows = true;
  save(files.b, documentText("Main", { intro: "After the pane closed." }));
  await settle({ finishLoads: false });
}

async function edgeSession() {
  step = "start";
  await clock.idle();

  step = "open, and an editor connects";
  await show(files.link);
  await settle();
  const editor = connectEditor();
  await settle();

  step = "the page answers false to a patch";
  app.answer = (script) => (call(script) === "patch" ? false : undefined);
  save(files.a, documentText("Main", { intro: "Refused." }));
  await settle();
  app.answer = null;

  step = "the page never answers a patch";
  app.answer = (script) => (call(script) === "patch" ? new Promise(() => {}) : undefined);
  save(files.a, documentText("Main", { intro: "Unanswered." }));
  await settle();
  app.answer = null;

  step = "the reader follows a link while a patch is pending";
  let answerPatch = null;
  app.answer = (script) => (call(script) === "patch" ? new Promise((resolve) => (answerPatch = resolve)) : undefined);
  save(files.a, documentText("Main", { intro: "Patched while leaving." }));
  await clock.runFor(300);
  record("patch pending", answerPatch !== null);
  input("mouseUp");
  pane.navigate(urlOf(files.other));
  pane.go(urlOf(files.other));
  answerPatch?.(true);
  app.answer = null;
  await show(files.other);
  await settle();
  input("mouseUp");
  pane.navigate(urlOf(files.link));
  pane.go(urlOf(files.link));
  await show(files.link);
  await settle();

  step = "a save lands while a follow-up waits for a diagram";
  hidden.gate = (script) => wait(script.includes("mermaid.render") ? 400 : 100);
  fs.writeFileSync(
    files.other,
    "# Other\n\n```js\nconst fresh = 4;\n```\n\n```mermaid\ngraph LR; X-->Y\n```\n\nEnd.\n",
  );
  input("mouseUp");
  pane.navigate(urlOf(files.other));
  pane.go(urlOf(files.other));
  await show(files.other);
  await clock.runFor(72);
  fs.writeFileSync(
    files.other,
    "# Other\n\nSaved during the follow-up.\n\n```js\nconst fresh = 4;\n```\n\n```mermaid\ngraph LR; X-->Y\n```\n\nEnd.\n",
  );
  app.poll(files.other);
  await settle();
  hidden.gate = () => wait(ANSWER_AFTER_FIRST_PAGE_WAIT_MS);
  input("mouseUp");
  pane.navigate(urlOf(files.link));
  pane.go(urlOf(files.link));
  await show(files.link);
  await settle();

  step = "an editor moves three times during one scroll";
  app.answer = (script) => (call(script) === "scrollToLine" ? later(50, 7) : undefined);
  editor.send({ file: files.a, line: 10 });
  editor.send({ file: files.a, line: 20 });
  editor.send({ file: files.a, line: 30 });
  await clock.runFor(60);
  editor.send({ file: files.a, line: 40 });
  await settle();
  app.answer = null;

  step = "the colours change while an editor's line is known";
  terminal.root.info.colors = { light: true };
  terminal.options.onColors();
  await settle();

  step = "the colours change twice during a load, then a save";
  terminal.root.info.colors = {};
  terminal.options.onColors();
  await settle({ finishLoads: false });
  terminal.root.info.colors = { light: true };
  terminal.options.onColors();
  save(files.a, documentText("Main", { intro: "Saved in a load." }));
  await settle({ finishLoads: false });

  step = "the load finishes, but the page answers no generation";
  app.answer = (script) => (call(script) === "generation" ? "none" : undefined);
  await settle();
  app.answer = null;
  await settle();

  step = "two requests while the text changes";
  fs.writeFileSync(files.a, documentText("Main", { extra: "```js\nconst first = 9;\n```" }));
  const first = app.request(files.link);
  first.then((response) => record("first response", response.status, response.html.length));
  await clock.runFor(3);
  fs.writeFileSync(files.a, documentText("Main", { extra: "```js\nconst second = 10;\n```" }));
  const second = app.request(files.link);
  second.then((response) => record("second response", response.status, response.html.length));
  app.poll(files.link);
  await clock.until(Promise.all([first, second]));
  await settle();

  step = "a request in flight, then a save of the same text";
  fs.writeFileSync(files.a, documentText("Main", { extra: "```js\nconst beside = 11;\n```" }));
  const third = app.request(files.link);
  third.then((response) => record("third response", response.status, response.html.length));
  app.poll(files.link);
  await clock.until(third);
  await settle();

  step = "a save the renderer refuses, then a good one";
  save(files.a, ">".repeat(2000) + " deep\n");
  await settle();
  save(files.a, documentText("Main", { intro: "Good again." }));
  await settle();

  step = "polls and a directory event while a check runs";
  fs.writeFileSync(files.a, documentText("Main", { intro: "Check one." }));
  app.poll(files.link);
  app.poll(files.link);
  directoryListeners.get(path.dirname(files.a))?.("change", "main.md");
  await clock.runFor(7);
  fs.writeFileSync(files.a, documentText("Main", { intro: "Check two." }));
  app.poll(files.link);
  await clock.runFor(3);
  app.poll(files.link);
  await settle();

  step = "a save that makes a whole page with new code, then a balanced one";
  save(files.a, documentText("Main", { extra: "<div>\n\n*a*</b>\n\n```js\nconst whole = 12;\n```" }));
  await settle();
  save(files.a, documentText("Main", { intro: "Balanced again." }));
  await settle();

  step = "the reader scrolls, the page answers topLine late, the colours change between";
  app.answer = (script) => (call(script) === "topLine" ? later(30, 12) : undefined);
  input("mouseWheel");
  await clock.runFor(55);
  input("mouseWheel");
  terminal.options.onColors();
  await settle();
  app.answer = null;

  step = "the reader scrolls, the page answers at once, an editor is connected";
  let top = 50;
  app.answer = (script) => (call(script) === "topLine" ? (top += 3) : undefined);
  for (let wheel = 0; wheel < 3; wheel++) {
    input("mouseWheel");
    await clock.runFor(20);
  }
  await clock.runFor(400);
  app.answer = null;
  await settle();

  step = "the pane is destroyed, then colours, an editor move, a wheel and a save";
  pane.throws = true;
  pane.loadingThrows = true;
  terminal.options.onColors();
  editor.send({ file: files.a, line: 3 });
  input("mouseWheel");
  save(files.a, documentText("Main", { intro: "After the pane closed." }));
  await settle({ finishLoads: false });
}

const sessions = { main: mainSession, edges: edgeSession };

async function main() {
  try {
    await sessions[sessionName]();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const normal = normaliser({ dir, userData, build: root });
  fs.writeFileSync(output, JSON.stringify(normal(trace)));
  process.exit(0);
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(1);
});
