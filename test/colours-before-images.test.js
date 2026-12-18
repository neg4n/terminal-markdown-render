const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, urlOf } = require("./pane-page");

const file = path.join(userData, "README.md");
const withCode = (code) => `# Title\n\n![badge](https://example.com/badge.png)\n\n\`\`\`js\n${code}\n\`\`\`\n`;
fs.writeFileSync(file, withCode("first"));
const app = startApp(file);

const codeElement = () => app.dom.window.document.querySelector("main pre code");
const code = () => codeElement().innerHTML;

test("code gets its colours while the page's images are still loading", async () => {
  const releases = holdCalls();
  await app.parse((await app.request()).html);
  assert.equal(code(), "first\n");
  hidden.answerAfter(null);
  releases[0]();
  assert.ok(await until(() => code().includes("t-keyword")), "the code is coloured before the images load");
  pane.finishLoad(urlOf(file));
});

test("a save shows while the page's images are still loading", async () => {
  await app.parse((await app.request()).html);
  fs.writeFileSync(file, withCode("second"));
  app.poll();
  assert.ok(await until(() => codeElement().textContent === "second\n"), "the save is shown before the images load");
  pane.finishLoad(urlOf(file));
});
