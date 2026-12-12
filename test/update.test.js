const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData, settle, withoutSyncServer } = require("./fake-electron");

withoutSyncServer();

const { startApp, until } = require("./pane-page");

const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Start\n");
const app = startApp(file);

const text = () => app.dom.window.document.querySelector("main")?.textContent ?? "";

async function save(content) {
  const before = app.counts();
  fs.writeFileSync(file, content);
  app.poll();
  await until(() => pane.reloads !== before.reloads || app.patches() !== before.patches);
  await settle();
  return { reloads: pane.reloads - before.reloads, patches: app.patches() - before.patches };
}

const PLAIN = "# Title\n\nOne paragraph.\n\n## Part\n\nAnother paragraph.\n";

test("a save patches the page in place, and so does the next one", async () => {
  await save(PLAIN);
  await app.show();
  assert.deepEqual(await save(PLAIN.replace("One", "First")), { reloads: 0, patches: 1 });
  assert.match(text(), /First paragraph/);
  assert.deepEqual(await save(PLAIN.replace("Another", "Second")), { reloads: 0, patches: 1 });
  assert.match(text(), /Second paragraph/);
  assert.doesNotMatch(text(), /First paragraph/);
});

test("a save to a document whose raw HTML spans blocks patches, and one whose raw HTML is not balanced reloads", async () => {
  await save(PLAIN);
  await app.show();
  const held = `${PLAIN}\n<details>\n\nInside\n\n</details>\n`;
  assert.deepEqual(await save(held), { reloads: 0, patches: 1 });
  assert.deepEqual(await save(held.replace("Inside", "Within")), { reloads: 0, patches: 1 });
  assert.match(text(), /Within/);
  assert.deepEqual(await save(`${PLAIN}\n<div>\n\n*a*</b>\n`), { reloads: 1, patches: 0 });
});

test("a save that adds the first formula reloads, and one that adds the first code block patches", async () => {
  await save(PLAIN);
  await app.show();
  assert.deepEqual(await save(`${PLAIN}\nA formula $x^2$.\n`), { reloads: 1, patches: 0 });
  await save(PLAIN);
  await app.show();
  assert.deepEqual(await save(`${PLAIN}\n\`\`\`js\nconst x = 1;\n\`\`\`\n`), { reloads: 0, patches: 1 });
});

test("a file that cannot be shown, and a notice on screen, reload", async () => {
  await save(PLAIN);
  await app.show();
  const reloads = pane.reloads;
  fs.rmSync(file);
  app.poll();
  await until(() => pane.reloads !== reloads);
  assert.equal(pane.reloads, reloads + 1);
  await app.show();
  assert.equal(app.dom.window.document.querySelector("main"), null);
  assert.deepEqual(await save(PLAIN), { reloads: 1, patches: 0 });
});

test("a patch the page refuses or that fails reloads", async () => {
  await save(PLAIN);
  await app.show();
  app.answer = (script) => (script.includes(".patch({") ? false : undefined);
  assert.deepEqual(await save(PLAIN.replace("One", "Uno")), { reloads: 1, patches: 1 });
  await app.show();
  app.answer = (script) => (script.includes(".patch({") ? Promise.reject(new Error("gone")) : undefined);
  assert.deepEqual(await save(PLAIN.replace("One", "Eins")), { reloads: 1, patches: 1 });
  app.answer = null;
});
