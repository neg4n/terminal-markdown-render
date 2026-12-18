const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const { JSDOM } = require("jsdom");

const { fillBrowserGaps } = require("./browser-gaps");
const { pane, registered, settle, withoutSyncServer } = require("./fake-electron");

if (process.env.XDG_STATE_HOME === undefined) withoutSyncServer();

const urlOf = (target) => "md://local" + pathToFileURL(target).pathname;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(done, ms = 2000) {
  for (let waited = 0; !done() && waited < ms; waited += 5) await wait(5);
  return done();
}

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
    browser: null,
    answer: null,
    polls,
    poll: (target = file) => polls.get(target)?.(),
    request: async (target = file) => {
      const response = await registered.handler(new Request(urlOf(target)));
      return { status: response.status, html: await response.text() };
    },
    parse: async (html, target = file) => {
      app.dom = new JSDOM(html, { runScripts: "outside-only" });
      app.dom.window.scrollTo = () => {};
      app.browser = fillBrowserGaps(app.dom.window);
      pane.parse(urlOf(target));
      await settle();
    },
    load: async (html, target = file) => {
      await app.parse(html, target);
      pane.finishLoad(urlOf(target));
      await settle();
    },
    show: async (target = file) => app.load((await app.request(target)).html, target),
    text: () => app.dom?.window.document.querySelector("main")?.textContent ?? "",
    patches: () => pane.scripts.filter((script) => script.includes(".patch({")).length,
    counts: () => ({ reloads: pane.reloads, patches: app.patches() }),
    save: async (content, target = file) => {
      const before = app.counts();
      fs.writeFileSync(target, content);
      app.poll(target);
      await until(() => pane.reloads > before.reloads || app.patches() > before.patches);
      await wait(20);
      return { reloads: pane.reloads - before.reloads, patches: app.patches() - before.patches };
    },
  };
  pane.answerWith((script) => {
    const custom = app.answer?.(script);
    return custom === undefined ? (app.dom?.window.eval(script) ?? null) : custom;
  });
  return app;
}

module.exports = { startApp, until, wait, urlOf };
