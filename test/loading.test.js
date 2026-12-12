const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { answerAll, hidden, holdCalls, pane, settle, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
// Its raw HTML is not simply balanced, so a save reloads the page.
const unbalanced = (word) =>
  "<div>\n\n*a*</b>\n\n# Project\n\n" + Array.from({ length: 80 }, (_, index) => `${word} paragraph ${index}.\n\n`).join("");
fs.writeFileSync(file, unbalanced("First"));
fs.writeFileSync(other, "# Other\n\n```js\nsecond\n```\n");
const app = startApp(file);

// The pane's document is now html, as when a navigation commits, before the load finishes.
function commit(html) {
  app.dom = new JSDOM(html, { runScripts: "outside-only" });
  app.dom.window.scrollTo = () => {};
}

test("two quick saves of a page that reloads reload it twice at most, and the reader stays at their line", async () => {
  // The line the reader is at: a scroll sets it and a read of the top line gives it, once the page has its script.
  // A new page starts at line 1.
  let line = 1;
  const installed = () => app.dom.window.eval(`typeof globalThis[Symbol.for("terminal-markdown-render")]`) === "object";
  app.answer = (script) => {
    if (!installed()) return undefined;
    const scroll = /\.scrollToLine\((\d+)\)/.exec(script);
    if (scroll) line = Number(scroll[1]);
    return scroll || script.endsWith(".topLine()") ? line : undefined;
  };
  // Commits what the app now serves and finishes the load, as the pane does for a reload.
  const loadAgain = async () => {
    commit((await app.request()).html);
    line = 1;
    pane.load(urlOf(file));
    await settle();
  };
  await app.show();
  line = 40;
  fs.writeFileSync(file, unbalanced("Second"));
  app.poll();
  assert.ok(await until(() => pane.reloads === 1), "the first save reloads");
  commit((await app.request()).html);
  line = 1;
  fs.writeFileSync(file, unbalanced("Third"));
  app.poll();
  await wait(30);
  pane.load(urlOf(file));
  await settle();
  // Serves each further reload the app asks for, until it asks for none.
  for (let served = 1; await until(() => pane.reloads > served, 1000); served += 1) await loadAgain();
  assert.ok(pane.reloads <= 2, `${pane.reloads} reloads`);
  assert.match(app.text(), /Third paragraph 0/);
  assert.equal(line, 40);
  app.answer = null;
});

test("going back while a follow-up of the page left is pending reloads nothing", async () => {
  pane.navigate(urlOf(file));
  await app.show(file);
  pane.navigate(urlOf(other));
  const releases = holdCalls();
  await app.show(other);
  const before = app.counts();
  commit((await app.request(file)).html);
  pane.go(urlOf(file));
  hidden.gate = null;
  await answerAll(releases);
  await wait(50);
  assert.deepEqual(app.counts(), before);
  pane.load(urlOf(file));
  await wait(50);
  assert.deepEqual(app.counts(), before);
});
