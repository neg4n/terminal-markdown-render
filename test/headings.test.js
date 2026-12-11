const assert = require("node:assert/strict");
const { test } = require("node:test");

const { renderBody } = require("./renderer");

test("a heading gets its slug as id", async () => {
  const body = await renderBody("## Getting Started, Fast!\n");
  assert.match(body, /<h2 id="getting-started-fast">Getting Started, Fast!<\/h2>/);
});

test("a repeated heading gets a numbered id", async () => {
  const body = await renderBody("# Usage\n\n# Usage\n\n# Usage\n");
  const ids = [...body.matchAll(/<h1 id="([^"]*)">/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["usage", "usage-1", "usage-2"]);
});

test("a heading without letters or digits gets no id, and later ones are numbered as on GitHub", async () => {
  const body = await renderBody("# !!!\n\n# !!!\n\n# 😀\n\n# Usage\n");
  const headings = [...body.matchAll(/<h1( id="[^"]*")?>/g)].map((match) => match[0]);
  assert.deepEqual(headings, ["<h1>", '<h1 id="-1">', '<h1 id="-2">', '<h1 id="usage">']);
});

test("each document numbers its headings from scratch", async () => {
  await renderBody("# Usage\n");
  const body = await renderBody("# Usage\n");
  assert.match(body, /<h1 id="usage">/);
});
