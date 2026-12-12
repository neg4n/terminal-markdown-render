const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
const PARAGRAPHS = 200;
// A document of a heading and PARAGRAPHS + 1 paragraphs, the first naming the save.
const text = (save) =>
  `# Title\n\nSave ${save}.\n\n` + Array.from({ length: PARAGRAPHS }, (_, k) => `Line ${k} of the text.\n\n`).join("");
fs.writeFileSync(file, text(0));

// The stats the app makes of the file, and what runs once the next of them has been taken.
let stats = 0;
let afterStat = null;
const stat = fs.promises.stat;
fs.promises.stat = async (target, ...rest) => {
  if (target === file) stats += 1;
  const result = await stat(target, ...rest);
  if (target === file) afterStat?.();
  return result;
};

// Each write is followed by a poll, as a watcher's event follows it.
const app = startApp(file);
const paragraphs = () => app.dom.window.document.querySelectorAll("main > p").length;

test("a save written in place in parts never shows a cut-short or empty page", async () => {
  await app.show();
  let save = 0;
  for (const gap of [5, 20]) {
    for (let round = 0; round < 3; round++) {
      const content = text(++save);
      const reloads = pane.reloads;
      const seen = new Set();
      const sample = setInterval(() => seen.add(paragraphs()), 1);
      try {
        const descriptor = fs.openSync(file, "w");
        app.poll();
        await wait(gap);
        fs.writeSync(descriptor, content.slice(0, 600));
        app.poll();
        await wait(gap);
        fs.writeSync(descriptor, content.slice(600));
        fs.closeSync(descriptor);
        app.poll();
        assert.ok(await until(() => app.text().includes(`Save ${save}.`)), `save ${save} is shown`);
      } finally {
        clearInterval(sample);
      }
      assert.equal(pane.reloads, reloads, `save ${save} reloaded`);
      assert.deepEqual([...seen], [PARAGRAPHS + 1], `the page during save ${save}`);
    }
  }
});

test("an ordinary save waits for one more stat that agrees", async () => {
  await app.show();
  await wait(50);
  const patches = app.patches();
  stats = 0;
  fs.writeFileSync(file, text("ordinary"));
  app.poll();
  assert.ok(await until(() => app.patches() > patches));
  // The stat that sees the change, the one that agrees, the check that the file can be served, and the one that
  // sees nothing changed while the file was read.
  assert.equal(stats, 4);
  assert.match(app.text(), /Save ordinary\./);
});

test("a file emptied after the stat that saw its save is not shown empty while it is written again", async () => {
  await app.show();
  const reloads = pane.reloads;
  const seen = new Set();
  const sample = setInterval(() => seen.add(paragraphs()), 1);
  try {
    afterStat = () => {
      afterStat = null;
      fs.writeFileSync(file, "");
      setTimeout(() => fs.writeFileSync(file, text("refilled")), 25);
    };
    fs.writeFileSync(file, text("before emptied"));
    app.poll();
    assert.ok(await until(() => app.text().includes("Save refilled.")), "the refilled file is shown");
  } finally {
    clearInterval(sample);
  }
  assert.equal(pane.reloads, reloads);
  assert.deepEqual([...seen], [PARAGRAPHS + 1]);
});

test("a file that is emptied is shown empty", async () => {
  await app.show();
  const { reloads, patches } = app.counts();
  fs.writeFileSync(file, "");
  app.poll();
  assert.ok(await until(() => pane.reloads > reloads || app.patches() > patches));
  if (pane.reloads > reloads) await app.show();
  assert.equal(app.text(), "");
  fs.writeFileSync(file, text(0));
});
