const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");
const { startApp, urlOf, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
fs.writeFileSync(file, "# Title\n\nOne paragraph.\n");
fs.writeFileSync(other, "# Other\n\nAnother paragraph.\n");
const app = startApp(file);

const generationOf = (html) => Number(/name="tmr\.generation" content="(\d+)"/.exec(html)?.[1]);

// Loads html at target with the page's answer to the generation held until the returned function is called.
async function loadHolding(html, target = file) {
  let release = null;
  app.answer = (script) => {
    if (release !== null || !script.endsWith(".generation")) return undefined;
    return new Promise((resolve) => {
      release = () => resolve(generationOf(html));
    });
  };
  await app.load(html, target);
  app.answer = null;
  assert.ok(release, "the app asks the page for its generation");
  return release;
}

test("the generation a replaced page answers late is not taken for the page that replaced it", async () => {
  await app.show();
  const release = await loadHolding((await app.request()).html);
  await app.show();
  release();
  await wait(20);
  assert.deepEqual(await app.save("# Title\n\nTwo paragraph.\n"), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Two paragraph/);
});

test("a page whose generation comes after the pane went back to another file sets no stat for that file", async () => {
  await app.show();
  const release = await loadHolding((await app.request()).html);
  pane.go(urlOf(other));
  release();
  await wait(100);
  // The other file's page from the history carries a stamp the app does not know.
  const { html } = await app.request(other);
  const reloads = pane.reloads;
  await app.load(html.replace(/name="tmr\.generation" content="\d+"/, 'name="tmr.generation" content="999999"'), other);
  await wait(100);
  assert.equal(pane.reloads, reloads, "nothing changed, so nothing reloads");
});
