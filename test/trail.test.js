const assert = require("node:assert/strict");
const { test } = require("node:test");

const { trailOf } = require("../dist/trail.js");

const a = "md://local/home/me/a.md";
const b = "md://local/home/me/b.md";
const c = "md://local/home/me/c.md";

test("one document is one stop, the current one", () => {
  assert.deepEqual(trailOf([a], 0), { older: [], current: "a.md", newer: [] });
});

test("entries of one document that differ by fragment are one stop, and a stop behind targets its last entry", () => {
  const urls = [a, `${a}#x`, b, `${b}#y`, `${b}#z`, c];
  assert.deepEqual(trailOf(urls, 5), {
    older: [
      { label: "a.md", entry: 1 },
      { label: "b.md", entry: 4 },
    ],
    current: "c.md",
    newer: [],
  });
});

test("a stop ahead targets its first entry, and any entry of the current stop makes it current", () => {
  const urls = [a, `${a}#x`, b, `${b}#y`, c];
  const ahead = { older: [], current: "a.md", newer: [{ label: "b.md", entry: 2 }, { label: "c.md", entry: 4 }] };
  assert.deepEqual(trailOf(urls, 0), ahead);
  assert.deepEqual(trailOf(urls, 1), ahead);
  assert.deepEqual(trailOf(urls, 3), {
    older: [{ label: "a.md", entry: 1 }],
    current: "b.md",
    newer: [{ label: "c.md", entry: 4 }],
  });
});

test("a document visited again after another is a second stop with the same name", () => {
  assert.deepEqual(trailOf([a, b, `${a}#x`], 1), {
    older: [{ label: "a.md", entry: 0 }],
    current: "b.md",
    newer: [{ label: "a.md", entry: 2 }],
  });
});

test("names that two documents share take parent folders until they differ", () => {
  const urls = ["md://local/r/README.md", "md://local/r/docs/README.md", "md://local/r/docs/guide.md"];
  assert.deepEqual(trailOf(urls, 2), {
    older: [
      { label: "r/README.md", entry: 0 },
      { label: "docs/README.md", entry: 1 },
    ],
    current: "guide.md",
    newer: [],
  });
  assert.deepEqual(trailOf(["md://local/x/a/n.md", "md://local/y/a/n.md"], 1), {
    older: [{ label: "x/a/n.md", entry: 0 }],
    current: "y/a/n.md",
    newer: [],
  });
  assert.deepEqual(trailOf(["md://local/a/n.md", "md://local/x/a/n.md"], 1), {
    older: [{ label: "a/n.md", entry: 0 }],
    current: "x/a/n.md",
    newer: [],
  });
});

test("labels are decoded file names", () => {
  assert.equal(trailOf(["md://local/d/my%20notes%23.md"], 0).current, "my notes#.md");
});

test("entries that are not documents are left out, and with one active there is no trail", () => {
  const urls = ["about:blank", a, "https://example.com/", `${a}#x`, "md://local/", b];
  assert.deepEqual(trailOf(urls, 5), { older: [{ label: "a.md", entry: 3 }], current: "b.md", newer: [] });
  assert.equal(trailOf(urls, 2), null);
  assert.equal(trailOf([], 0), null);
});
