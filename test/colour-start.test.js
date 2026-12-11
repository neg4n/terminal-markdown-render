const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { answerAll, hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
// Its raw HTML is not simply balanced, so the page cannot be patched.
fs.writeFileSync(file, "<div>\n\n*a*</b>\n\n# Title\n\n```js\nfirst\n```\n");
const releases = holdCalls();
const app = startApp(file);

const code = () => app.dom.window.document.querySelector("main pre code").innerHTML;

test("the page the app starts with reloads once to colour its code when it cannot be patched", async () => {
  await app.show();
  assert.equal(code(), "first\n");
  hidden.gate = null;
  await answerAll(releases);
  assert.ok(await until(() => pane.reloads === 1), "the start-up page reloads");
  await app.show();
  assert.equal(code(), '<span class="t-keyword">f</span>irst\n');
  await wait(100);
  assert.deepEqual(app.counts(), { reloads: 1, patches: 0 });
});
