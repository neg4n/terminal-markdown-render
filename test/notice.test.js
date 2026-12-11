const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { noticePage, readFailure, renderFailure } = require("../dist/notice.js");

const COLORS = {
  bg: "rgba(1, 2, 3, 1.000)",
  fg: "rgba(4, 5, 6, 1.000)",
  muted: "rgba(7, 8, 9, 1.000)",
  accent: "red",
  hairline: "red",
  field: "red",
  red: "red",
  green: "red",
  yellow: "red",
  magenta: "red",
  cyan: "red",
};

function readError(target) {
  try {
    fs.readFileSync(target, "utf8");
  } catch (error) {
    return error;
  }
  throw new Error(`reading ${target} did not fail`);
}

test("noticePage names the file, gives the reason and uses the terminal colours", () => {
  const html = noticePage("/docs/notes.md", "The file does not exist.", COLORS);
  assert.match(html, /<h1>notes\.md<\/h1>/);
  assert.match(html, /The file does not exist\./);
  assert.match(html, /\/docs\/notes\.md/);
  assert.match(html, /background: rgba\(1, 2, 3, 1\.000\)/);
});

test("noticePage escapes the file name and the reason", () => {
  const html = noticePage("/tmp/<img src=x onerror=alert(1)>.md", 'bad "<script>" & more', COLORS);
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&#60;img src=x onerror=alert\(1\)&#62;\.md/);
});

test("readFailure says why a file could not be read", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-notice-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const missing = readFailure(readError(path.join(dir, "missing.md")));
  assert.equal(missing.status, 404);
  assert.match(missing.reason, /does not exist/);

  const directory = path.join(dir, "folder.md");
  fs.mkdirSync(directory);
  assert.match(readFailure(readError(directory)).reason, /directory/);

  const locked = path.join(dir, "locked.md");
  fs.writeFileSync(locked, "# locked");
  fs.chmodSync(locked, 0o000);
  if (process.getuid && process.getuid() !== 0) {
    assert.match(readFailure(readError(locked)).reason, /[Pp]ermission/);
  }
});

test("renderFailure carries the error message", () => {
  const notice = renderFailure(new RangeError("Maximum call stack size exceeded"));
  assert.match(notice.reason, /could not be rendered: Maximum call stack size exceeded/);
});
