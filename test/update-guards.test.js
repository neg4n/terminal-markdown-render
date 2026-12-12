const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, holdCalls, pane, userData } = require("./fake-electron");
const { startApp, until, urlOf } = require("./pane-page");

const file = path.join(userData, "README.md");
const other = path.join(userData, "OTHER.md");
const PLAIN = "# Title\n\nOne paragraph.\n\n## Part\n\nAnother paragraph.\n";
const CODE = (code) => `${PLAIN}\n\`\`\`js\n${code}\n\`\`\`\n`;
fs.writeFileSync(file, PLAIN);
fs.writeFileSync(other, PLAIN);
const app = startApp(file);

function holdPatch() {
  let settle = null;
  app.answer = (script) => {
    if (settle || !script.includes(".patch({")) return undefined;
    return new Promise((resolve) => {
      settle = resolve;
    });
  };
  return (value) => {
    app.answer = null;
    settle(value);
  };
}

async function quietSave(content, target = file) {
  const before = app.counts();
  fs.writeFileSync(target, content);
  app.poll(target);
  await until(() => false, 100);
  const after = app.counts();
  return { reloads: after.reloads - before.reloads, patches: after.patches - before.patches };
}

test("a save while the page navigates to another document neither patches nor reloads", async () => {
  await app.save(PLAIN);
  await app.show();
  pane.willNavigate(urlOf(other));
  assert.deepEqual(await quietSave(PLAIN.replace("One", "Uno")), { reloads: 0, patches: 0 });
  pane.willNavigate(urlOf(file));
  await app.show();
});

test("a save while a reload loads is shown by the page that loads, without another reload", async () => {
  await app.save(PLAIN);
  await app.show();
  assert.deepEqual(await app.save(`${PLAIN}\nA formula $x^2$.\n`), { reloads: 1, patches: 0 });
  assert.deepEqual(await quietSave(PLAIN.replace("One", "Eins")), { reloads: 0, patches: 0 });
  const before = app.counts();
  await app.show();
  await until(() => false, 100);
  assert.match(app.text(), /Eins paragraph/);
  assert.deepEqual(app.counts(), before);
});

test("a save of a document the pane went to through the history reloads it once it loaded", async () => {
  await app.save(PLAIN);
  await app.show();
  pane.reportUrl(urlOf(other));
  assert.deepEqual(await quietSave(PLAIN.replace("One", "Una"), other), { reloads: 0, patches: 0 });
  const { reloads } = app.counts();
  pane.finishLoad(urlOf(other));
  assert.ok(await until(() => pane.reloads === reloads + 1), "the page that loaded is reloaded");
  pane.willNavigate(urlOf(file));
  await app.show();
});

test("a page that loads while a save renders is planned against again, and patched once", async () => {
  await app.save(CODE("a"));
  await app.show();
  const fresh = await app.request();
  const releases = holdCalls();
  const { reloads, patches } = app.counts();
  fs.writeFileSync(file, CODE("b"));
  app.poll();
  assert.ok(await until(() => releases.length > 0), "the render waits for the highlighter");
  await app.load(fresh.html);
  hidden.answerAfter(null);
  releases[0]();
  assert.ok(await until(() => app.patches() > patches));
  await until(() => false, 50);
  assert.deepEqual(app.counts(), { reloads, patches: patches + 1 });
  assert.match(app.text(), /^b$/m);
});

test("a page that loads while a patch is in flight is planned against again, and patched", async () => {
  await app.save(PLAIN);
  await app.show();
  const fresh = await app.request();
  const answer = holdPatch();
  const { reloads, patches } = app.counts();
  fs.writeFileSync(file, PLAIN.replace("One", "Ein"));
  app.poll();
  assert.ok(await until(() => app.patches() > patches), "the patch call is made");
  await app.load(fresh.html);
  answer(false);
  assert.ok(await until(() => app.patches() > patches + 1), "the new page is patched");
  await until(() => false, 50);
  assert.equal(pane.reloads, reloads);
  assert.match(app.text(), /Ein paragraph/);
});

test("an answer served before the last page load is forgotten, so a page built from it reloads on save", async () => {
  await app.save(PLAIN);
  await app.show();
  const early = await app.request();
  await app.show();
  await app.load(early.html);
  assert.deepEqual(await app.save(PLAIN.replace("One", "Un")), { reloads: 1, patches: 0 });
});
