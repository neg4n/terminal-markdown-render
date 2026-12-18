const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const directory = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-two-part-"));
const file = path.join(directory, "README.md");
const paragraphs = Array.from({ length: 100 }, (_, k) => `Paragraph ${k}.\n\n`);
const whole = paragraphs.join("");
const half = paragraphs.slice(0, 50).join("");

let pollFile = null;
fs.watchFile = (_target, _options, listener) => (pollFile = listener);
fs.unwatchFile = () => {};
fs.watch = () => {
  throw new Error("no watching here");
};

const inFlight = [];
const stat = fs.promises.stat;
fs.promises.stat = (target, ...rest) => {
  const result = stat(target, ...rest);
  if (target === file) inFlight.push(result.catch(() => {}));
  return result;
};
const turn = () => new Promise((resolve) => setImmediate(resolve));

// Waits for the checks the watcher has started, however many, and for what they lead to.
async function checksDone() {
  await turn();
  while (inFlight.length > 0) {
    await Promise.all(inFlight.splice(0));
    await turn();
  }
}

const { FileWatch } = require("../dist/watched-file.js");

async function watching(t) {
  fs.writeFileSync(file, whole);
  let saves = 0;
  const watch = new FileWatch(() => (saves += 1));
  watch.follow(file);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const check = async () => {
    pollFile();
    await checksDone();
  };
  const step = async () => {
    t.mock.timers.tick(5);
    await checksDone();
  };
  return { saves: () => saves, check, step };
}

test("a file rewritten in place, shorter, is not taken as saved while the writer may still be writing", async (t) => {
  const { saves, check, step } = await watching(t);
  const descriptor = fs.openSync(file, "w");
  fs.writeSync(descriptor, half);
  await check();
  for (let ms = 5; ms <= 30; ms += 5) await step();
  assert.equal(saves(), 0, "the first half is taken as the save");
  fs.writeSync(descriptor, whole.slice(half.length));
  fs.closeSync(descriptor);
  for (let ms = 0; ms < 150 && saves() === 0; ms += 5) await step();
  assert.equal(saves(), 1);
});

test("a shorter file moved into place is taken as saved once one more check agrees", async (t) => {
  const { saves, check, step } = await watching(t);
  const written = path.join(directory, "README.md.new");
  fs.writeFileSync(written, half);
  fs.renameSync(written, file);
  await check();
  await step();
  assert.equal(saves(), 1);
});

test("a file rewritten in place, longer, is taken as saved once one more check agrees", async (t) => {
  const { saves, check, step } = await watching(t);
  fs.writeFileSync(file, whole + "One more paragraph.\n");
  await check();
  await step();
  assert.equal(saves(), 1);
});
