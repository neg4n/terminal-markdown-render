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

const directory = path.join(userData, "docs");
fs.mkdirSync(directory);
const file = path.join(directory, "README.md");
fs.writeFileSync(file, "# One\n");
process.argv[2] = file;
require("../dist/app.js");

const url = (target) => "md://local" + pathToFileURL(target).pathname;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Waits up to two seconds for the pane to have reloaded `count` times.
async function reloaded(count) {
  for (let waited = 0; pane.reloads < count && waited < 2000; waited += 10) await wait(10);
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

test("a write to another file in the directory does not reload", async () => {
  await wait(300);
  const before = pane.reloads;
  fs.writeFileSync(path.join(directory, "other.md"), "# Other\n");
  await wait(300);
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
