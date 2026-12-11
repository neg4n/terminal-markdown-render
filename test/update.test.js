const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { JSDOM } = require("jsdom");

const { pane, registered, userData, settle } = require("./fake-electron");

// A path the sync server cannot listen on, so the app leaves no socket behind and the test process can exit.
process.env.XDG_STATE_HOME = "/dev/null";

// Saves are seen only when a test calls `poll`.
const polls = new Map();
fs.watchFile = (target, _options, listener) => polls.set(target, listener);
fs.unwatchFile = (target) => polls.delete(target);
fs.watch = () => {
  throw new Error("no watching here");
};

const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Start\n");
process.argv[2] = file;
require("../dist/app.js");
const url = "md://local" + pathToFileURL(file).pathname;

// The page in the pane, where the app's scripts run, unless `refuse` answers them.
let dom = null;
let refuse = null;
pane.answer = (script) => refuse?.(script) ?? dom?.window.eval(script) ?? null;

const patchCalls = () => pane.scripts.filter((script) => script.includes(".patch({")).length;
const text = () => dom.window.document.querySelector("main")?.textContent ?? "";

// The pane loads the page the app serves for the file.
async function show() {
  const response = await registered.handler(new Request(url));
  dom = new JSDOM(await response.text(), { runScripts: "outside-only" });
  dom.window.scrollTo = () => {};
  pane.load(url);
  await settle();
}

// Writes the file and lets the poll see it; gives how many reloads and patch calls followed.
async function save(content) {
  const reloads = pane.reloads;
  const patches = patchCalls();
  fs.writeFileSync(file, content);
  polls.get(file)?.();
  for (let waited = 0; waited < 2000 && pane.reloads === reloads && patchCalls() === patches; waited += 5) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await settle();
  return { reloads: pane.reloads - reloads, patches: patchCalls() - patches };
}

const PLAIN = "# Title\n\nOne paragraph.\n\n## Part\n\nAnother paragraph.\n";

test("a save patches the page in place, and so does the next one", async () => {
  await save(PLAIN);
  await show();
  assert.deepEqual(await save(PLAIN.replace("One", "First")), { reloads: 0, patches: 1 });
  assert.match(text(), /First paragraph/);
  assert.deepEqual(await save(PLAIN.replace("Another", "Second")), { reloads: 0, patches: 1 });
  assert.match(text(), /Second paragraph/);
  assert.doesNotMatch(text(), /First paragraph/);
});

test("a save to a document whose raw HTML spans blocks patches, and one whose raw HTML is not balanced reloads", async () => {
  await save(PLAIN);
  await show();
  const held = `${PLAIN}\n<details>\n\nInside\n\n</details>\n`;
  assert.deepEqual(await save(held), { reloads: 0, patches: 1 });
  assert.deepEqual(await save(held.replace("Inside", "Within")), { reloads: 0, patches: 1 });
  assert.match(text(), /Within/);
  assert.deepEqual(await save(`${PLAIN}\n<div>\n\n*a*</b>\n`), { reloads: 1, patches: 0 });
});

test("a save that adds the first formula reloads, and one that adds the first code block patches", async () => {
  await save(PLAIN);
  await show();
  assert.deepEqual(await save(`${PLAIN}\nA formula $x^2$.\n`), { reloads: 1, patches: 0 });
  await save(PLAIN);
  await show();
  assert.deepEqual(await save(`${PLAIN}\n\`\`\`js\nconst x = 1;\n\`\`\`\n`), { reloads: 0, patches: 1 });
});

test("a file that cannot be shown, and a notice on screen, reload", async () => {
  await save(PLAIN);
  await show();
  const reloads = pane.reloads;
  fs.rmSync(file);
  polls.get(file)?.();
  for (let waited = 0; waited < 2000 && pane.reloads === reloads; waited += 5) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(pane.reloads, reloads + 1);
  await show();
  assert.equal(dom.window.document.querySelector("main"), null);
  assert.deepEqual(await save(PLAIN), { reloads: 1, patches: 0 });
});

test("a patch the page refuses or that fails reloads", async () => {
  await save(PLAIN);
  await show();
  refuse = (script) => (script.includes(".patch({") ? false : undefined);
  assert.deepEqual(await save(PLAIN.replace("One", "Uno")), { reloads: 1, patches: 1 });
  await show();
  refuse = (script) => (script.includes(".patch({") ? Promise.reject(new Error("gone")) : undefined);
  assert.deepEqual(await save(PLAIN.replace("One", "Eins")), { reloads: 1, patches: 1 });
  refuse = null;
});
