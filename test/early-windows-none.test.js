const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { hidden, registered, userData, settle } = require("./fake-electron");

// A path the sync server cannot listen on, so the app leaves no socket behind and the test process can exit.
process.env.XDG_STATE_HOME = "/dev/null";
const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Prose\n\nNo code here, only `a span`.\n\n```text\nplain\n```\n");
process.argv[2] = file;
require("../dist/app.js");
const url = "md://local" + pathToFileURL(file).pathname;

test("a document without code to highlight or draw starts no window", async () => {
  await settle();
  assert.equal(hidden.windows.length, 0);
  const response = await registered.handler(new Request(url));
  assert.equal(response.status, 200);
  assert.equal(hidden.windows.length, 0);
});
