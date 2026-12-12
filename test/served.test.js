const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");
const { startApp, until, urlOf } = require("./pane-page");

const file = path.join(userData, "README.md");
const created = path.join(userData, "NEW.md");
// The document shows itself as an image through `count` distinct URLs, each of which the pane asks the app for.
const selfEmbedding = (word, count) =>
  `# Title\n\n${word} paragraph.\n\n` +
  Array.from({ length: count }, (_, index) => `![me](README.md?${index})`).join("\n") +
  "\n";
fs.writeFileSync(file, selfEmbedding("One", 6));
const app = startApp(file);

test("a page that shows itself as an image many times is patched on a save", async () => {
  const page = await app.request();
  for (let index = 0; index < 6; index++) await app.request();
  await app.load(page.html);
  assert.deepEqual(await app.save(selfEmbedding("Two", 6)), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Two paragraph/);
});

test("a file created after its not-found notice was served and before it loaded is shown", async () => {
  pane.navigate(urlOf(created));
  const notice = await app.request(created);
  assert.equal(notice.status, 404);
  fs.writeFileSync(created, "# Created\n\nText.\n");
  const { reloads } = app.counts();
  await app.load(notice.html, created);
  assert.ok(await until(() => pane.reloads === reloads + 1), "the page reloads to show the file");
});
