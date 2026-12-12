const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { pane, userData } = require("./fake-electron");

// A path the sync server cannot listen on, so the app leaves no socket behind and the test process can exit.
process.env.XDG_STATE_HOME = "/dev/null";

// The poll runs only when a test calls `poll`, so a reload without it came from a directory event.
const polls = new Map();
fs.watchFile = (target, _options, listener) => polls.set(target, listener);
fs.unwatchFile = (target) => polls.delete(target);
const poll = (target) => polls.get(target)?.();

// fs.watch as it is, or throwing while `watchFails` is set. Each watcher the app opens is kept.
const realWatch = fs.watch;
let watchFails = false;
const watchers = [];
fs.watch = (...args) => {
  if (watchFails) throw new Error("no watching here");
  const watcher = realWatch(...args);
  watchers.push(watcher);
  return watcher;
};

// The stats the app makes of each file.
const stats = new Map();
const stat = fs.promises.stat;
fs.promises.stat = (target, ...rest) => {
  stats.set(target, (stats.get(target) ?? 0) + 1);
  return stat(target, ...rest);
};

const directory = path.join(userData, "docs");
fs.mkdirSync(directory);
const file = path.join(directory, "README.md");
fs.writeFileSync(file, "# One\n");
process.argv[2] = file;
require("../dist/app.js");

const url = (target) => "md://local" + pathToFileURL(target).pathname;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits up to two seconds for the pane to have reloaded `count` times, and lets the reload finish.
async function reloaded(count) {
  for (let waited = 0; pane.reloads < count && waited < 2000; waited += 10) await wait(10);
  pane.load(pane.url);
  return pane.reloads;
}

pane.load(url(file));

test("a write to the shown file reloads once, without the poll", async () => {
  const before = pane.reloads;
  fs.writeFileSync(file, "# Two\n");
  assert.equal(await reloaded(before + 1), before + 1);
  poll(file);
  await wait(300);
  assert.equal(pane.reloads, before + 1);
});

test("a save that renames a new file over the shown one reloads", async () => {
  const before = pane.reloads;
  const temporary = path.join(directory, ".README.md.tmp");
  fs.writeFileSync(temporary, "# Three\n");
  fs.renameSync(temporary, file);
  assert.equal(await reloaded(before + 1), before + 1);
  await wait(300);
  assert.equal(pane.reloads, before + 1);
});

test("a write to another file in the directory checks the shown file but does not reload", async () => {
  await wait(300);
  const before = pane.reloads;
  const checks = stats.get(file) ?? 0;
  fs.writeFileSync(path.join(directory, "other.md"), "# Other\n");
  await wait(300);
  assert.ok((stats.get(file) ?? 0) > checks, "the event checks the shown file");
  assert.equal(pane.reloads, before);
});

test("a watcher that errors leaves the poll to see saves", async () => {
  await wait(300);
  const before = pane.reloads;
  for (const watcher of watchers) watcher.emit("error", new Error("watch failed"));
  fs.writeFileSync(file, "# Four\n");
  await wait(300);
  assert.equal(pane.reloads, before);
  poll(file);
  assert.equal(await reloaded(before + 1), before + 1);
});

test("a directory fs.watch cannot watch leaves the poll to see saves", async () => {
  watchFails = true;
  const other = path.join(userData, "elsewhere", "NOTES.md");
  fs.mkdirSync(path.dirname(other));
  fs.writeFileSync(other, "# Notes\n");
  pane.load(url(other));
  const before = pane.reloads;
  fs.writeFileSync(other, "# More notes\n");
  await wait(300);
  assert.equal(pane.reloads, before);
  poll(other);
  assert.equal(await reloaded(before + 1), before + 1);
});

test("a file opened by a name in another case reloads on a write through its name on disk", async (t) => {
  watchFails = false;
  const folder = path.join(userData, "case");
  fs.mkdirSync(folder);
  const onDisk = path.join(folder, "README.md");
  const opened = path.join(folder, "readme.md");
  fs.writeFileSync(onDisk, "# One\n");
  if (!fs.existsSync(opened)) return t.skip("the volume tells names apart by case");
  pane.load(url(opened));
  await wait(100);
  const before = pane.reloads;
  fs.writeFileSync(onDisk, "# Two\n");
  assert.equal(await reloaded(before + 1), before + 1);
});

test("a folder the shown file left is no longer watched", async () => {
  watchFails = false;
  const left = path.join(userData, "left", "README.md");
  const moved = path.join(userData, "moved", "README.md");
  for (const target of [left, moved]) {
    fs.mkdirSync(path.dirname(target));
    fs.writeFileSync(target, "# Here\n");
  }
  pane.load(url(left));
  await wait(100);
  pane.load(url(moved));
  await wait(100);
  const checks = stats.get(moved) ?? 0;
  fs.writeFileSync(path.join(path.dirname(left), "other.md"), "# Other\n");
  await wait(200);
  assert.equal(stats.get(moved) ?? 0, checks, "a write in the old folder checks nothing");
  fs.writeFileSync(path.join(path.dirname(moved), "other.md"), "# Other\n");
  await wait(200);
  assert.ok((stats.get(moved) ?? 0) > checks, "a write in the new folder checks the shown file");
});
