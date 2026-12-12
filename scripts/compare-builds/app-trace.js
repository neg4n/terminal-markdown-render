// Runs one build's dist/app.js through a scripted session against the frozen fakes in this folder, on a virtual
// clock, and writes every effect in order to the file named by the third argument: scripts sent to the page and
// its answers, reloads, file calls, socket writes, titles, hidden-window events and stderr lines.
// Usage: node app-trace.js <build root> <adapter> <output file>
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const Module = require("node:module");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const {
  installClock,
  normaliser,
  orderFileCalls,
  plain,
  recordWindows,
  resolveDistFrom,
  shortened,
  stubLayout,
} = require("./sandbox");

const [root, adapterPath, output] = process.argv.slice(2);
const clock = installClock();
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

// The frozen fake ignores the terminal's colours and the root's callbacks; this layer keeps both, and records the
// title and the reloads.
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

// The sync server listens nowhere; an editor is a fake socket handed to its connection listener.
let connectionListener = null;
net.createServer = (listener) => {
  connectionListener = listener;
  const server = new EventEmitter();
  server.listen = () => server;
  server.close = () => server;
  return server;
};

orderFileCalls(record, (target) => [dir, userData, realUserData].some((prefix) => target.startsWith(prefix)));
const api = require(adapterPath)(root);
recordWindows(hidden, BrowserWindow, record, api.windows().canonicalScript);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const KEYWORDS = /\b(?:const|def|return)\b/g;
hidden.lex = async (code) =>
  [...code.matchAll(KEYWORDS)].map(({ index, 0: word }) => ({ type: "keyword", start: index, end: index + word.length }));
hidden.draw = async (code) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><text>${code.length}</text></svg>`;
// Colours and diagrams answer after the first page's wait, so they arrive as follow-ups.
hidden.gate = () => wait(100);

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

// Runs the clock until nothing is waiting; a load the app started is finished by serving and loading the page.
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

async function session() {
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

async function main() {
  try {
    await session();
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
