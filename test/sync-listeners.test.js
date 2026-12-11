const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

// A short directory: a Unix socket path must stay under about 100 bytes. A file of its own, so these servers do not
// take the socket of the server sync.test.js keeps open.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
const { startSync } = require("../dist/sync.js");

test.after(() => fs.rmSync(state, { recursive: true, force: true }));

test("starting and closing the sync server leaves no exit listener behind", () => {
  const before = process.listenerCount("exit");
  for (let round = 0; round < 20; round++) startSync({ onConnect: () => {}, onPosition: () => {} }).close();
  assert.equal(process.listenerCount("exit"), before);
});
