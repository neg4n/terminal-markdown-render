const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { placement } = require("../dist/args.js");

const CLI = path.join(__dirname, "..", "dist", "cli.js");

// Every case here fails on its arguments, before a pane could open.
function run(...args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", stdio: "pipe", timeout: 10000 });
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-cli-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a directory is not a file", (t) => {
  const dir = tempDir(t);
  const result = run(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a file/);
});

test("a broken symlink is not a file", (t) => {
  const link = path.join(tempDir(t), "notes.md");
  fs.symlinkSync("missing.md", link);
  const result = run(link);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a file/);
});

test("a missing path is no such file", (t) => {
  const result = run(path.join(tempDir(t), "missing.md"));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no such file/);
});

test("a path below a file is no such file", (t) => {
  const file = path.join(tempDir(t), "a.md");
  fs.writeFileSync(file, "x");
  const below = path.join(file, "x");
  const result = run(below);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), `terminal-markdown-render: no such file: ${below}`);
});

test("--size without --split is refused when the preview would take over a terminal", () => {
  const where = placement({ split: null, size: 0.4 }, true);
  assert.equal(where.kind, "invalid");
  assert.match(where.reason, /--size needs --split/);
});

test("--size is fine whenever the preview opens a new pane", () => {
  assert.equal(placement({ split: "down", size: 0.4 }, true).kind, "pane");
  assert.equal(placement({ split: null, size: 0.4 }, false).kind, "pane");
  assert.equal(placement({ split: null, size: null }, true).kind, "here");
});
