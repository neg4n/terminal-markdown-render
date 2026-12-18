const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { userData } = require("./fake-electron");
const { startApp } = require("./pane-page");

const file = path.join(userData, "README.md");
fs.writeFileSync(file, "Text\n");
const app = startApp(file);

const entries = () =>
  [...app.dom.window.document.querySelectorAll("#tmr\\.outline a")].map((link) => link.getAttribute("href"));

test("saves that add or remove the second heading patch the outline instead of reloading the page", async () => {
  await app.show();
  assert.deepEqual(entries(), []);
  assert.deepEqual(await app.save("# One\n\nText\n"), { reloads: 0, patches: 1 });
  assert.deepEqual(entries(), ["#one"]);
  assert.deepEqual(await app.save("# One\n\nText\n\n## Two\n"), { reloads: 0, patches: 1 });
  assert.deepEqual(entries(), ["#one", "#two"]);
  assert.deepEqual(await app.save("Text\n"), { reloads: 0, patches: 1 });
  assert.deepEqual(entries(), []);
});
