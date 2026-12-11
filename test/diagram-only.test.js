const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
// No code block shows once the diagram is drawn.
fs.writeFileSync(file, "# Title\n\nSome text.\n\n```mermaid\ngraph A\n```\n\nMore text.\n");
const app = startApp(file);

const page = () => app.dom.window.document;

test("a document whose only fence is a diagram gets the drawing by a patch", async () => {
  const releases = [];
  hidden.gate = (script) => (script.includes("mermaid.render(") ? new Promise((release) => releases.push(release)) : undefined);
  await app.show();
  assert.notEqual(page().querySelector("main code.language-mermaid"), null);
  hidden.gate = null;
  for (const release of releases) release();
  assert.ok(await until(() => app.patches() > 0 || pane.reloads > 0), "the page changes");
  await wait(50);
  assert.notEqual(page().querySelector("main div.mermaid img"), null);
  assert.deepEqual(app.counts(), { reloads: 0, patches: 1 });
});
