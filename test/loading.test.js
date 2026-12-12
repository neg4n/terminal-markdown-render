const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { answerAll, hidden, holdCalls, pane, settle, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");
const { pageThatCannotBePatched } = require("./renderer");

const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
const unpatchable = (word) =>
  pageThatCannotBePatched(
    "# Project\n\n" + Array.from({ length: 80 }, (_, index) => `${word} paragraph ${index}.\n\n`).join(""),
  );
fs.writeFileSync(file, unpatchable("First"));
fs.writeFileSync(other, "# Other\n\n```js\nsecond\n```\n");
const app = startApp(file);

function commit(html) {
  app.dom = new JSDOM(html, { runScripts: "outside-only" });
  app.dom.window.scrollTo = () => {};
}

test("two quick saves of a page that reloads reload it twice at most, and the reader stays at their line", async () => {
  let line = 1;
  const installed = () => app.dom.window.eval(`typeof globalThis[Symbol.for("terminal-markdown-render")]`) === "object";
  app.answer = (script) => {
    if (!installed()) return undefined;
    const scroll = /\.scrollToLine\((\d+)\)/.exec(script);
    if (scroll) line = Number(scroll[1]);
    return scroll || script.endsWith(".topLine()") ? line : undefined;
  };
  const loadAgain = async () => {
    commit((await app.request()).html);
    line = 1;
    pane.finishLoad(urlOf(file));
    await settle();
  };
  await app.show();
  line = 40;
  fs.writeFileSync(file, unpatchable("Second"));
  app.poll();
  assert.ok(await until(() => pane.reloads === 1), "the first save reloads");
  commit((await app.request()).html);
  line = 1;
  fs.writeFileSync(file, unpatchable("Third"));
  app.poll();
  await wait(30);
  pane.finishLoad(urlOf(file));
  await settle();
  for (let served = 1; await until(() => pane.reloads > served, 1000); served += 1) await loadAgain();
  assert.ok(pane.reloads <= 2, `${pane.reloads} reloads`);
  assert.match(app.text(), /Third paragraph 0/);
  assert.equal(line, 40);
  app.answer = null;
});

test("going back while a follow-up of the page left is pending reloads nothing", async () => {
  pane.willNavigate(urlOf(file));
  await app.show(file);
  pane.willNavigate(urlOf(other));
  const releases = holdCalls();
  await app.show(other);
  const before = app.counts();
  commit((await app.request(file)).html);
  pane.reportUrl(urlOf(file));
  hidden.answerAfter(null);
  await answerAll(releases);
  await wait(50);
  assert.deepEqual(app.counts(), before);
  pane.finishLoad(urlOf(file));
  await wait(50);
  assert.deepEqual(app.counts(), before);
});
