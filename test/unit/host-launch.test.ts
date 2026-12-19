import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterAll, test } from "vitest";

import { startHost } from "../../src/host-launch";
import { launcherLog } from "../../src/pixel-launcher";

// Cleanups registered by tests and helpers, run once the file's tests are done.
const later: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of later.reverse()) await cleanup();
});

const directory = fs.mkdtempSync("/tmp/tmr-");
later.push(() => fs.rmSync(directory, { recursive: true, force: true }));

// Stands in for Electron: records how it was started, says something on stderr and exits.
const stub = path.join(directory, "electron-stub");
fs.writeFileSync(
  stub,
  `#!${process.execPath}
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
let terminal = true;
try {
  fs.closeSync(fs.openSync("/dev/tty", "r"));
} catch {
  terminal = false;
}
const group = Number(execFileSync("ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim());
fs.writeFileSync(process.env.STUB_RECORD, JSON.stringify({
  argv: process.argv.slice(2),
  env: process.env,
  cwd: process.cwd(),
  terminal,
  leadsItsGroup: group === process.pid,
}));
process.stderr.write("stub stderr\\n");
`,
);
fs.chmodSync(stub, 0o755);

test("a host is started detached, in the state directory, without launch-only variables, its stderr appended to the log", async () => {
  const record = path.join(directory, "record.json");
  const address = path.join(directory, "state", "terminal-markdown-render", "host-0123456789ab.sock");
  const env = {
    PATH: process.env.PATH,
    XDG_STATE_HOME: path.join(directory, "state"),
    PIXEL_ELECTRON_APP: stub,
    STUB_RECORD: record,
    PIXEL_FPS: "60",
    PIXEL_TTY: "/dev/ttys001",
    PIXEL_EMBED: "/tmp/embed.sock",
    OSC7577_TOKEN: "t".repeat(22),
    ELECTRON_RUN_AS_NODE: "1",
    TERMINAL_MARKDOWN_RENDER_CLI_PID: "4242",
  };
  const log = launcherLog(env);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, "before\n");

  // The started host is unreferenced, so that a CLI need not wait for it; this keeps the test alive meanwhile.
  const alive = setInterval(() => {}, 1000);
  await startHost({ address, entry: "/opt/tmr/dist/host.js", env }).exited;
  clearInterval(alive);

  const seen = JSON.parse(fs.readFileSync(record, "utf8"));
  assert.deepEqual(seen.argv.slice(1, 3), ["/opt/tmr/dist/host.js", address]);
  assert.match(seen.argv[0], /bootstrap\.js$/);
  assert.equal(fs.realpathSync(seen.cwd), fs.realpathSync(path.dirname(address)));
  assert.equal(seen.terminal, false);
  assert.equal(seen.leadsItsGroup, true);
  assert.equal(seen.env.PIXEL_FPS, "60");
  for (const name of ["PIXEL_TTY", "PIXEL_EMBED", "OSC7577_TOKEN", "ELECTRON_RUN_AS_NODE", "TERMINAL_MARKDOWN_RENDER_CLI_PID"]) {
    assert.equal(seen.env[name], undefined, name);
  }
  assert.equal(fs.readFileSync(log, "utf8"), "before\nstub stderr\n");
  assert.equal(fs.statSync(path.dirname(address)).mode & 0o777, 0o700);
});
