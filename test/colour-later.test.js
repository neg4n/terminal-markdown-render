const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { answerAll, hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
const withCode = (code) => `# Title\n\nSome text.\n\n\`\`\`js\n${code}\n\`\`\`\n`;
fs.writeFileSync(file, withCode("first"));
const app = startApp(file);

// The code block of the page on screen as the reader sees it: coloured when the highlighter's span is in it.
const code = () => app.dom.window.document.querySelector("main pre code").innerHTML;
const lexes = () => hidden.scripts.length;

test("a slow highlighter gives a page with plain code at once, then one patch that colours it", async () => {
  const releases = holdCalls();
  const before = app.counts();
  await app.show();
  assert.equal(code(), "first\n");
  assert.equal(releases.length, 1, "the highlighting is still asked for");
  await wait(50);
  assert.deepEqual(app.counts(), before);
  hidden.gate = null;
  releases[0]();
  assert.ok(await until(() => app.patches() > before.patches), "the page is patched");
  await wait(50);
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
  assert.equal(code(), '<span class="t-keyword">f</span>irst\n');
});

test("a highlighter that answers within the wait gives one page with coloured code and nothing after", async () => {
  fs.writeFileSync(file, withCode("second"));
  const before = app.counts();
  const asked = lexes();
  await app.show();
  assert.equal(lexes(), asked + 1);
  assert.equal(code(), '<span class="t-keyword">s</span>econd\n');
  await wait(100);
  assert.deepEqual(app.counts(), before);
});

test("saves while the highlighting is held end on the latest content, coloured, without a reload", async () => {
  fs.writeFileSync(file, withCode("third"));
  await app.show();
  const releases = holdCalls();
  const before = app.counts();
  assert.deepEqual(await app.save(withCode("fourth")), { reloads: 0, patches: 1 });
  assert.equal(code(), "fourth\n");
  assert.deepEqual(await app.save(withCode("fifth")), { reloads: 0, patches: 1 });
  assert.equal(code(), "fifth\n");
  hidden.gate = null;
  await answerAll(releases);
  assert.ok(await until(() => code().includes("t-keyword")), "the latest code is coloured");
  await wait(50);
  assert.equal(code(), '<span class="t-keyword">f</span>ifth\n');
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 3 });
});

test("highlighting that gives no spans leads to no update", async () => {
  const lex = hidden.lex;
  hidden.lex = async () => [];
  try {
    fs.writeFileSync(file, withCode("sixth"));
    const releases = holdCalls();
    const before = app.counts();
    await app.show();
    assert.equal(code(), "sixth\n");
    hidden.gate = null;
    await answerAll(releases);
    await wait(100);
    assert.deepEqual(app.counts(), before);
  } finally {
    hidden.lex = lex;
  }
});

test("a page that cannot be patched stays plain when its highlighting comes late, rather than reload", async () => {
  // The raw element holds the blocks after it, so the page cannot be patched.
  fs.writeFileSync(file, `<details>\n\n${withCode("held")}\n</details>\n`);
  const releases = holdCalls();
  const before = app.counts();
  await app.show();
  assert.equal(code(), "held\n");
  hidden.gate = null;
  await answerAll(releases);
  await wait(100);
  assert.deepEqual(app.counts(), before);
});

// Last: a highlighter that fails twice in a row is turned off until the app restarts.
test("highlighting that fails leads to no update", async () => {
  hidden.lex = async () => {
    throw new Error("the lexer broke");
  };
  fs.writeFileSync(file, withCode("seventh"));
  const releases = holdCalls();
  const before = app.counts();
  await app.show();
  assert.equal(code(), "seventh\n");
  hidden.gate = null;
  await answerAll(releases);
  await wait(100);
  assert.deepEqual(app.counts(), before);
  assert.equal(pane.reloads, before.reloads);
});
