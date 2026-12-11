const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { hidden, registered, userData, settle } = require("./fake-electron");

// A path the sync server cannot listen on, so the app leaves no socket behind and the test process can exit.
process.env.XDG_STATE_HOME = "/dev/null";
const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Code\n\n```js\nconst x = 1;\n```\n\n```mermaid\ngraph TD\n  A --> B\n```\n");
process.argv[2] = file;
require("../dist/app.js");
const url = "md://local" + pathToFileURL(file).pathname;

const partitions = () => hidden.windows.map((window) => window.options.webPreferences.partition);

test("the lexer and diagram windows start before the first page is asked for, and the page uses them", async () => {
  await settle();
  assert.deepEqual(partitions().sort(), ["diagrams", "highlighter"]);
  const response = await registered.handler(new Request(url));
  const page = await response.text();
  assert.match(page, /<span class="t-keyword">c<\/span>/);
  assert.match(page, /<div class="mermaid">/);
  assert.deepEqual(partitions().sort(), ["diagrams", "highlighter"]);
});
