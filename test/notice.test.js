const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { spawnSync } = require("node:child_process");

const { noticePage, readFailure, renderFailure, servingProblem } = require("../dist/notice.js");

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

test("servingProblem refuses what is not a regular file, and Markdown over 32 MiB", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-serve-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const MiB = 1024 * 1024;

  const regular = path.join(dir, "notes.md");
  fs.writeFileSync(regular, "# notes");
  assert.equal(await servingProblem(regular, 32 * MiB), null);

  const notRegular = /not a regular file/;
  const directory = path.join(dir, "folder.md");
  fs.mkdirSync(directory);
  assert.match((await servingProblem(directory, 32 * MiB)).reason, notRegular);
  for (const device of ["/dev/zero", "/dev/null"]) {
    const link = path.join(dir, `${path.basename(device)}.md`);
    fs.symlinkSync(device, link);
    assert.match((await servingProblem(link, 32 * MiB)).reason, notRegular, device);
    assert.match((await servingProblem(link, Infinity)).reason, notRegular, device);
  }

  const huge = path.join(dir, "huge.md");
  assert.equal(spawnSync("truncate", ["-s", `${32 * MiB + 1}`, huge]).status, 0);
  assert.match((await servingProblem(huge, 32 * MiB)).reason, /too large/);
  assert.equal(await servingProblem(huge, Infinity), null);
  fs.truncateSync(huge, 32 * MiB);
  assert.equal(await servingProblem(huge, 32 * MiB), null);

  assert.equal((await servingProblem(path.join(dir, "missing.md"), 32 * MiB)).status, 404);
});

test("a path below a file is a missing file", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-notice-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "a.md");
  fs.writeFileSync(file, "x");
  assert.deepEqual(await servingProblem(path.join(file, "x"), Infinity), { status: 404, reason: "The file does not exist." });
  assert.deepEqual(readFailure(readError(path.join(file, "x"))), { status: 404, reason: "The file does not exist." });
});

test("readFailure and renderFailure give a notice for a rejection that cannot be turned into a string", () => {
  const bare = Object.create(null);
  assert.equal(readFailure(bare).status, 500);
  assert.match(readFailure(bare).reason, /^The file could not be read: /);
  assert.match(renderFailure(bare).reason, /^The file could not be rendered: /);
});

test("renderFailure carries the error message", () => {
  const notice = renderFailure(new RangeError("Maximum call stack size exceeded"));
  assert.match(notice.reason, /could not be rendered: Maximum call stack size exceeded/);
});

test("renderFailure says when a document is nested too deeply", async () => {
  const { createRenderer } = require("../dist/render.js");
  const render = createRenderer({ highlight: async (codes) => codes.map(() => []) });
  const error = await render(`${">".repeat(101)} a\n`, "t", COLORS).catch((reason) => reason);
  assert.equal(renderFailure(error).reason, "The document is nested too deeply to preview.");
});
