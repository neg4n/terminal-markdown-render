const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { userData } = require("./fake-electron");
const { startApp, until } = require("./pane-page");

const file = path.join(userData, "README.md");
// A document that shows itself as an image, so loading its page asks for the file a second time.
const V1 = "# Title\n\nOne paragraph.\n\n![me](README.md)\n\nLast.\n";
fs.writeFileSync(file, V1);
const app = startApp(file);

const mainOf = (html) => new JSDOM(html).window.document.querySelector("main").innerHTML;
const shownMain = () => app.dom.window.document.querySelector("main").innerHTML;

test("a page patched after its image request read a later save ends equal to a fresh load", async () => {
  await app.show();
  const page = await app.request();
  const v2 = V1.replace("One", "Uno");
  // The save lands between the page's request and its image's request.
  fs.writeFileSync(file, v2);
  await app.request();
  const before = app.counts();
  await app.load(page.html);
  // The load checks the file against the stat the page's answer read, and patches in the save.
  assert.ok(await until(() => /Uno paragraph/.test(app.text())), "the load shows the save");
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
  assert.equal(shownMain(), mainOf((await app.request()).html));
  const v3 = v2.replace("Last", "Final");
  assert.deepEqual(await app.save(v3), { reloads: 0, patches: 1 });
  assert.equal(shownMain(), mainOf((await app.request()).html));
  assert.match(app.text(), /Uno paragraph[\s\S]*Final/);
});

test("a page whose stamp the app does not know reloads on a save", async () => {
  const { html } = await app.request();
  const unknown = html.replace(/<meta name="tmr\.generation" content="\d+">/, '<meta name="tmr.generation" content="999999">');
  assert.notEqual(unknown, html);
  await app.load(unknown);
  assert.deepEqual(await app.save(V1.replace("One", "Eins")), { reloads: 1, patches: 0 });
  await app.load(html.replace(/<meta name="tmr\.generation"[^>]*>/, ""));
  assert.deepEqual(await app.save(V1.replace("One", "Zwei")), { reloads: 1, patches: 0 });
});

test("raw HTML in the document cannot stamp the page", async () => {
  const forged = `<meta name="tmr.generation" content="1">\n\n${V1}`;
  fs.writeFileSync(file, forged);
  const { html } = await app.request();
  assert.equal(html.match(/tmr\.generation/g)?.length, 1);
  await app.load(html);
  assert.deepEqual(await app.save(forged.replace("One", "Drei")), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Drei paragraph/);
});
