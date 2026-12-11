// Runs dist/app.js under the fake Electron of fake-electron.js, with the page it serves loaded into jsdom as the
// pane's page, so the app's scripts run in it. Require it before anything else that loads the app.
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const { JSDOM } = require("jsdom");

const { pane, registered, settle } = require("./fake-electron");

// A path the sync server cannot listen on, so the app leaves no socket behind and the test process can exit.
process.env.XDG_STATE_HOME ??= "/dev/null";

const urlOf = (target) => "md://local" + pathToFileURL(target).pathname;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits until `done` holds or `ms` passed; gives whether it holds.
async function until(done, ms = 2000) {
  for (let waited = 0; !done() && waited < ms; waited += 5) await wait(5);
  return done();
}

// Starts the app on `file`. Saves are seen when a test calls `poll`, and, with `watch`, through fs.watch as well.
// `answer`, when it gives anything but undefined for a script, answers it instead of the page.
function startApp(file, { watch = false } = {}) {
  const polls = new Map();
  fs.watchFile = (target, _options, listener) => polls.set(target, listener);
  fs.unwatchFile = (target) => polls.delete(target);
  if (!watch) {
    fs.watch = () => {
      throw new Error("no watching here");
    };
  }
  process.argv[2] = file;
  require("../dist/app.js");
  const app = {
    dom: null,
    answer: null,
    polls,
    poll: (target = file) => polls.get(target)?.(),
    // The page the app serves for target, as the pane gets it.
    request: async (target = file) => {
      const response = await registered.handler(new Request(urlOf(target)));
      return { status: response.status, html: await response.text() };
    },
    // The pane shows html as the document at target, and reports the load finished.
    load: async (html, target = file) => {
      app.dom = new JSDOM(html, { runScripts: "outside-only" });
      app.dom.window.scrollTo = () => {};
      pane.load(urlOf(target));
      await settle();
    },
    show: async (target = file) => app.load((await app.request(target)).html, target),
    text: () => app.dom?.window.document.querySelector("main")?.textContent ?? "",
    patches: () => pane.scripts.filter((script) => script.includes(".patch({")).length,
    counts: () => ({ reloads: pane.reloads, patches: app.patches() }),
    // Writes target and lets the poll see it, then waits for the page to be patched or reloaded; gives how many of
    // each followed.
    save: async (content, target = file) => {
      const before = app.counts();
      fs.writeFileSync(target, content);
      app.poll(target);
      await until(() => pane.reloads > before.reloads || app.patches() > before.patches);
      await wait(20);
      return { reloads: pane.reloads - before.reloads, patches: app.patches() - before.patches };
    },
  };
  pane.answer = (script) => {
    const custom = app.answer?.(script);
    return custom === undefined ? (app.dom?.window.eval(script) ?? null) : custom;
  };
  return app;
}

module.exports = { startApp, until, wait, urlOf };
