const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { entryFor } = require("../dist/history.js");
const { pane, userData } = require("./fake-electron");
const { startApp, urlOf } = require("./pane-page");

const a = path.join(userData, "a.md");
const b = path.join(userData, "b.md");
const c = path.join(userData, "c.md");
const A = "# A\n\n[To B](b.md)\n\n## Part\n\nThis is A.\n";
fs.writeFileSync(a, A);
fs.writeFileSync(b, "# B\n\n[To C](c.md)\n");
fs.writeFileSync(c, "# C\n\nThis is C.\n");
const app = startApp(a);

function tabs() {
  return [...app.dom.window.document.querySelectorAll("#tmr\\.tabs .tab")].map((tab) => ({
    label: tab.textContent,
    current: tab.getAttribute("aria-current") === "page",
    ahead: tab.classList.contains("ahead"),
    href: tab.getAttribute("href"),
  }));
}

const labels = () => tabs().map(({ label, current, ahead }) => (current ? `[${label}]` : ahead ? `(${label})` : label));

function click(label) {
  const tab = tabs().find((candidate) => candidate.label === label);
  pane.input("mouseUp");
  return pane.willNavigate(tab.href);
}

test("before any link is followed, the tab row is the file's own tab", async () => {
  await app.show(a);
  assert.deepEqual(labels(), ["[a.md]"]);
});

test("the tab row lists the documents the links went through, the current one last", async () => {
  assert.ok(pane.follow(urlOf(b)));
  await app.show(b);
  assert.ok(pane.follow(urlOf(c)));
  await app.show(c);
  assert.deepEqual(labels(), ["a.md", "b.md", "[c.md]"]);
});

test("clicking a tab goes back to that document without a new history entry, and the documents ahead dim", async () => {
  const entries = pane.entries.length;
  const traversals = pane.traversals.length;
  assert.equal(click("a.md"), false);
  assert.equal(click("a.md"), false);
  assert.equal(pane.url, urlOf(a));
  assert.equal(pane.entries.length, entries);
  assert.deepEqual(pane.traversals.slice(traversals), [0]);
  await app.show(a);
  assert.match(app.text(), /This is A/);
  assert.deepEqual(labels(), ["[a.md]", "(b.md)", "(c.md)"]);

  assert.equal(click("c.md"), false);
  assert.equal(pane.url, urlOf(c));
  await app.show(c);
  assert.deepEqual(labels(), ["a.md", "b.md", "[c.md]"]);
});

test("a save keeps the painted tab row and still patches the page", async () => {
  await app.show(a);
  pane.key("o", { ctrl: true });
  pane.key("o", { ctrl: true });
  await app.show(a);
  assert.deepEqual(labels(), ["[a.md]", "(b.md)", "(c.md)"]);
  assert.deepEqual(await app.save(A.replace("This is A", "This is A, saved"), a), { reloads: 0, patches: 1 });
  assert.deepEqual(labels(), ["[a.md]", "(b.md)", "(c.md)"]);
});

test("a heading link in the page repaints the row, which drops the documents that were ahead", () => {
  assert.ok(pane.follow(`${urlOf(a)}#part`));
  assert.deepEqual(labels(), ["[a.md]"]);
});

test("an entry index travels to that entry, and never to the entry already active or loading", () => {
  const entry = (index) => ({ kind: "entry", index });
  assert.equal(entryFor(entry(0), 2, 3), 0);
  assert.equal(entryFor(entry(2), 0, 3), 2);
  assert.equal(entryFor(entry(1), 1, 3), null);
  assert.equal(entryFor(entry(3), 0, 3), null);
  assert.equal(entryFor(entry(-1), 0, 3), null);
  assert.equal(entryFor(entry(0.5), 0, 3), null);
});
