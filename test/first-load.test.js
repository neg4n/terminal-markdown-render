const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");

// Saves are seen only when a test calls `poll`, which none does here: what updates the page is the load itself.
const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
const page = (word) => `# Title\n\n${word} paragraph.\n`;
fs.writeFileSync(file, page("First"));
fs.writeFileSync(other, page("Other"));
const app = startApp(file);

test("a write after the first page was read and before it loaded is shown without a further save", async () => {
  const { html } = await app.request();
  assert.match(html, /First paragraph/);
  fs.writeFileSync(file, page("Written"));
  const before = app.counts();
  await app.load(html);
  assert.ok(await until(() => /Written paragraph/.test(app.text())), "the page shows the write");
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
});

test("a page whose file did not change since it was read is not updated when it loads", async () => {
  const before = app.counts();
  await app.show();
  await wait(100);
  assert.deepEqual(app.counts(), before);
  assert.match(app.text(), /Written paragraph/);
});

test("a write while a reload is answered is shown once the page loads", async () => {
  const { html } = await app.request();
  fs.writeFileSync(file, page("Reloaded"));
  const before = app.counts();
  await app.load(html);
  assert.ok(await until(() => /Reloaded paragraph/.test(app.text())), "the page shows the write");
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
});

test("a write to a linked document after it was read and before it loaded is shown", async () => {
  pane.navigate(urlOf(other));
  const { html } = await app.request(other);
  assert.match(html, /Other paragraph/);
  fs.writeFileSync(other, page("Linked"));
  const before = app.counts();
  await app.load(html, other);
  assert.ok(await until(() => /Linked paragraph/.test(app.text())), "the page shows the write");
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
});
