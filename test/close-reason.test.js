const assert = require("node:assert/strict");
const { test } = require("node:test");

const { exitCodeFor } = require("../dist/close-reason.js");

test("a pane stopped by a signal exits with pixel's code for it: 128 plus the signal number", () => {
  assert.equal(exitCodeFor({ kind: "signal", signal: "SIGTERM" }), 143);
  assert.equal(exitCodeFor({ kind: "signal", signal: "SIGHUP" }), 129);
  assert.equal(exitCodeFor({ kind: "signal", signal: "SIGINT" }), 130);
});

test("a pane whose CLI is gone ends quietly, one stopped by a failing host as a failure", () => {
  assert.equal(exitCodeFor({ kind: "owner-gone" }), 0);
  assert.equal(exitCodeFor({ kind: "host-failing" }), 1);
});
