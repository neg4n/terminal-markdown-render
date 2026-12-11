const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
// The raw element holds the blocks after it, so the page cannot be patched.
fs.writeFileSync(file, "<details>\n\n# Title\n\n```js\nfirst\n```\n\n```mermaid\ngraph A\n```\n\n</details>\n");
const releases = holdCalls();
const app = startApp(file);

const page = () => app.dom.window.document;
const code = () => page().querySelector("main code.language-js").innerHTML;
const diagramShown = () => page().querySelector("main div.mermaid img") !== null;

test("the page the app starts with reloads once for its code and diagram when it cannot be patched", async () => {
  await app.show();
  assert.equal(code(), "first\n");
  assert.equal(diagramShown(), false);
  assert.equal(releases.length, 2, "the highlighting and the drawing are both asked for");
  hidden.gate = null;
  for (const release of releases) release();
  assert.ok(await until(() => pane.reloads === 1), "the start-up page reloads");
  await app.show();
  assert.equal(code(), '<span class="t-keyword">f</span>irst\n');
  assert.equal(diagramShown(), true);
  await wait(100);
  assert.deepEqual(app.counts(), { reloads: 1, patches: 0 });
});
