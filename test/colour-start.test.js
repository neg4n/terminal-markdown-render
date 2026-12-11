const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { answerAll, hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
// Their raw HTML is not simply balanced, so their pages cannot be patched.
const unbalanced = (code) => `<div>\n\n*a*</b>\n\n# Title\n\n\`\`\`js\n${code}\n\`\`\`\n`;
fs.writeFileSync(file, unbalanced("first"));
fs.writeFileSync(other, unbalanced("other"));
const app = startApp(file);

const code = () => app.dom.window.document.querySelector("main pre code").innerHTML;

// Shows target while the highlighter holds its calls, with the mouse moving over the pane meanwhile, then answers
// them.
async function showHeld(target) {
  const releases = holdCalls();
  const shown = app.show(target);
  await wait(60);
  for (const listener of pane.listeners.get("input-event") ?? []) listener({}, { type: "mouseMove" });
  hidden.gate = null;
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
  pane.navigate(urlOf(other));
  await showHeld(other);
  assert.equal(code(), '<span class="t-keyword">o</span>ther\n');
  await wait(100);
  assert.deepEqual(app.counts(), { reloads: 0, patches: 0 });
});

test("a save of a page that cannot be patched reloads once, to a page with its new code coloured", async () => {
  pane.navigate(urlOf(file));
  await app.show(file);
  const lex = hidden.lex;
  hidden.lex = async (text) => {
    await wait(200);
    return lex(text);
  };
  try {
    fs.writeFileSync(file, unbalanced("edited"));
    app.poll();
    assert.ok(await until(() => pane.reloads === 1), "the save reloads");
    await app.show(file);
    assert.equal(code(), '<span class="t-keyword">e</span>dited\n');
    await wait(100);
    assert.deepEqual(app.counts(), { reloads: 1, patches: 0 });
  } finally {
    hidden.lex = lex;
  }
});
