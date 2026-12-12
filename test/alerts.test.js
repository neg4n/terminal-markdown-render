const assert = require("node:assert/strict");
const { test } = require("node:test");

const { renderBody } = require("./renderer");

test("a blockquote with an alert marker renders as an alert", async () => {
  const body = await renderBody("> [!WARNING]\n> Mind the *gap*.\n");
  assert.match(body, /^<!--line:1--><div class="markdown-alert markdown-alert-warning">/);
  assert.match(body, /<div class="markdown-alert-title"><span class="markdown-alert-icon"><svg[^]*<\/svg><\/span>Warning<\/div>/);
  assert.match(body, /<div class="markdown-alert-content"><p>Mind the <em>gap<\/em>.<\/p>\n<\/div><\/div>/);
});

test("an alert with a custom title shows that title", async () => {
  const body = await renderBody("> [!TIP] Shortcut\n> Use the keyboard.\n");
  assert.match(body, /<\/span>Shortcut<\/div>/);
});

test("a blockquote without a marker stays a blockquote", async () => {
  const body = await renderBody("> just a quote\n");
  assert.match(body, /<blockquote>\n<p>just a quote<\/p>\n<\/blockquote>/);
});
