const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, registered, userData } = require("./fake-electron");
const { startApp, urlOf } = require("./pane-page");

const a = path.join(userData, "a.md");
const b = path.join(userData, "b.md");
const A = "# A\n\n[To B](b.md)\n\n## Part\n\nThis is A.\n";
fs.writeFileSync(a, A);
fs.writeFileSync(b, "# B\n\nThis is B.\n");
const app = startApp(a);

const ctrl = { ctrl: true };

test("ctrl+o serves the earlier document again, and the page it shows takes the next save as a patch", async () => {
  await app.show(a);
  assert.ok(pane.follow(urlOf(b)));
  await app.show(b);
  assert.match(app.text(), /This is B/);

  assert.equal(pane.key("o", ctrl), true);
  assert.equal(pane.url, urlOf(a));
  const response = await registered.handler(new Request(urlOf(a)));
  assert.equal(response.headers.get("cache-control"), "no-store");
  await app.load(await response.text(), a);
  assert.match(app.text(), /This is A/);
  assert.deepEqual(await app.save(A.replace("This is A", "This is A, saved"), a), { reloads: 0, patches: 1 });
  assert.match(app.text(), /This is A, saved/);

  assert.equal(pane.key("i", ctrl), true);
  assert.equal(pane.url, urlOf(b));
  await app.show(b);
  assert.match(app.text(), /This is B/);
});

test("ctrl+o and ctrl+i do nothing past either end", async () => {
  const before = pane.traversals.length;
  assert.equal(pane.key("i", ctrl), true);
  assert.equal(pane.traversals.length, before);
  pane.key("o", ctrl);
  await app.show(a);
  assert.equal(pane.key("o", ctrl), true);
  assert.equal(pane.traversals.length, before + 1);
  assert.equal(pane.url, urlOf(a));
});

test("two quick ctrl+o steps go two entries back, the second from where the first is going", async () => {
  assert.ok(pane.follow(`${urlOf(a)}#part`));
  assert.ok(pane.follow(urlOf(b)));
  await app.show(b);
  const before = pane.traversals.length;
  pane.key("o", ctrl);
  pane.key("o", ctrl);
  assert.deepEqual(pane.traversals.slice(before), [1, 0]);
  assert.equal(pane.url, urlOf(a));
});

test("keys without a binding reach the page, and q quits", () => {
  for (const [key, mods] of [["j"], ["tab"], ["tab", ctrl], ["i"], ["o"]]) {
    assert.equal(pane.key(key, mods), undefined, key);
  }
  const stops = pane.stops;
  assert.equal(pane.key("q"), true);
  assert.equal(pane.stops, stops + 1);
});
