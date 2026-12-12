const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { answerAll, hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");
const { pageThatCannotBePatched } = require("./renderer");

const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
const unpatchable = (code) => pageThatCannotBePatched(`# Title\n\n\`\`\`js\n${code}\n\`\`\`\n`);
fs.writeFileSync(file, unpatchable("first"));
fs.writeFileSync(other, unpatchable("other"));
const app = startApp(file);

const code = () => app.dom.window.document.querySelector("main pre code").innerHTML;

async function showHeld(target) {
  const releases = holdCalls();
  const shown = app.show(target);
  await wait(60);
  pane.input("mouseMove");
  hidden.answerAfter(null);
  await answerAll(releases);
  await shown;
}

test("the page the app starts with waits for its colours when it cannot be patched", async () => {
  await showHeld(file);
  assert.equal(code(), '<span class="t-keyword">f</span>irst\n');
  await wait(100);
  assert.deepEqual(app.counts(), { reloads: 0, patches: 0 });
});

test("a page reached through a link waits for its colours when it cannot be patched", async () => {
  pane.willNavigate(urlOf(other));
  await showHeld(other);
  assert.equal(code(), '<span class="t-keyword">o</span>ther\n');
  await wait(100);
  assert.deepEqual(app.counts(), { reloads: 0, patches: 0 });
});

test("a save of a page that cannot be patched reloads once, to a page with its new code coloured", async () => {
  pane.willNavigate(urlOf(file));
  await app.show(file);
  const restoreLex = hidden.lexWith(async (text) => {
    await wait(200);
    return hidden.defaultLex(text);
  });
  try {
    fs.writeFileSync(file, unpatchable("edited"));
    app.poll();
    assert.ok(await until(() => pane.reloads === 1), "the save reloads");
    await app.show(file);
    assert.equal(code(), '<span class="t-keyword">e</span>dited\n');
    await wait(100);
    assert.deepEqual(app.counts(), { reloads: 1, patches: 0 });
  } finally {
    restoreLex();
  }
});
