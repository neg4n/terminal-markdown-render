const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");

// Counts the pages the app joins from their parts, which it needs only for a response body.
const pageParts = require("../dist/page-parts.js");
let joins = 0;
const { joinParts } = pageParts;
pageParts.joinParts = (parts) => {
  joins += 1;
  return joinParts(parts);
};

const { startApp } = require("./pane-page");

const file = path.join(userData, "README.md");
const page = (word) => `# Title\n\n${word} paragraph.\n\n## Part\n\nAnother paragraph.\n`;
fs.writeFileSync(file, page("First"));
const app = startApp(file);

// The page script with its functions is several kilobytes; a call to one of them is short.
const LONG = 1000;

test("a page load sends the page script once, and later calls to the page are short", async () => {
  const from = pane.scripts.length;
  await app.show();
  assert.deepEqual(await app.save(page("Second")), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Second paragraph/);
  const sent = pane.scripts.slice(from);
  assert.equal(sent.filter((script) => script.length > LONG).length, 1, "the page script is sent once");
  assert.ok(sent[0].length > LONG, "the page script is sent first");
  const calls = sent.slice(1);
  assert.ok(calls.length >= 2, "the app reads the generation and patches");
  for (const call of calls) assert.ok(call.length < 300, `a short call: ${call.length} characters`);
});

test("an update does not join the page from its parts, and a load does", async () => {
  await app.show();
  const before = joins;
  assert.deepEqual(await app.save(page("Third")), { reloads: 0, patches: 1 });
  assert.equal(joins, before);
  await app.show();
  assert.equal(joins, before + 1);
});

test("a page that loaded without the page script reloads on a save, which installs it", async () => {
  app.answer = (script) => (script.length > LONG ? null : undefined);
  await app.show();
  assert.deepEqual(await app.save(page("Fourth")), { reloads: 1, patches: 0 });
  app.answer = null;
  await app.show();
  assert.deepEqual(await app.save(page("Fifth")), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Fifth paragraph/);
});
