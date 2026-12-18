const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { exits, pane, settle, userData, withoutSyncServer } = require("./fake-electron");

withoutSyncServer();
const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Alone\n");
process.argv[2] = file;
require("../dist/app.js");

test("the preview run alone exits with its pane's code once q closes it", async () => {
  await settle();
  assert.deepEqual(exits, []);
  pane.endsOnStop = true;
  pane.press("q");
  assert.deepEqual(exits, [0]);
});
