const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { hidden, registered, userData, settle, withoutSyncServer } = require("./fake-electron");

withoutSyncServer();
const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Code\n\n```js\nconst x = 1;\n```\n\n```mermaid\ngraph TD\n  A --> B\n```\n");
process.argv[2] = file;
require("../dist/app.js");
const url = "md://local" + pathToFileURL(file).pathname;

const partitions = () => hidden.windows.map((window) => window.options.webPreferences.partition);

test("the lexer and diagram windows start before the first page is asked for, and the page uses them", async () => {
  // Both windows start on real I/O, so wait for them rather than a fixed number of turns.
  for (let round = 0; round < 50 && partitions().length < 2; round++) await settle();
  assert.deepEqual(partitions().sort(), ["diagrams", "highlighter"]);
  const response = await registered.handler(new Request(url));
  const page = await response.text();
  assert.match(page, /<span class="t-keyword">c<\/span>/);
  assert.match(page, /<div class="mermaid">/);
  assert.deepEqual(partitions().sort(), ["diagrams", "highlighter"]);
});
