const assert = require("node:assert/strict");
const { test } = require("node:test");

const { copyHref, historyHref, parsePageLink } = require("../dist/page-links.js");

test("a copy link names its code block, counted from 1", () => {
  assert.deepEqual(parsePageLink("md://copy/1"), { kind: "copy", block: 1 });
  assert.deepEqual(parsePageLink("md://copy/42"), { kind: "copy", block: 42 });
  assert.deepEqual(parsePageLink(copyHref(7)), { kind: "copy", block: 7 });
});

test("a history link names an entry of the pane's history, counted from 0", () => {
  assert.deepEqual(parsePageLink("md://history/0"), { kind: "travel", entry: 0 });
  assert.deepEqual(parsePageLink("md://history/12"), { kind: "travel", entry: 12 });
  assert.deepEqual(parsePageLink(historyHref(3)), { kind: "travel", entry: 3 });
});

test("a command link that names nothing is still a command, so it is never navigated to", () => {
  const urls = ["md://copy/", "md://copy/0", "md://copy/01", "md://copy/x", "md://copy/1/2", "md://copy/1?a", "md://copy/1#a"];
  urls.push("md://history/", "md://history/00", "md://history/-1", "md://history/1/2", "md://history/1?a", "md://history/1#a");
  urls.push("md://history/1234567890");
  for (const url of urls) assert.deepEqual(parsePageLink(url), { kind: "malformed" }, url);
});

test("other URLs are not command links", () => {
  for (const url of ["md://local/copy/1", "md://local/history/1", "https://copy/1", "https://history/1", "file:///history/1", "#copy", "not a url"]) {
    assert.equal(parsePageLink(url), null, url);
  }
});
