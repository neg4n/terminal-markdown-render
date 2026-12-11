const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { NestingTooDeep } = require("../dist/nesting.js");
const { colors, fakeHighlighter } = require("./renderer");

// Line i carries i quote markers, so the last line is `depth` quotes deep.
function growingQuote(depth) {
  return Array.from({ length: depth }, (_, i) => `${">".repeat(i + 1)} a`).join("\n") + "\n";
}

// Each item indented two more spaces than the one before, so the last is `depth` lists deep.
function listChain(depth) {
  return Array.from({ length: depth }, (_, i) => `${" ".repeat(2 * i)}- a`).join("\n") + "\n";
}

function fenceInListChain(depth) {
  const indent = " ".repeat(2 * depth);
  return `${listChain(depth)}${indent}\`\`\`\n${indent}code\n${indent}\`\`\`\n`;
}

// A quote holding a list holding a quote, and so on, `depth` containers in all.
function mixed(depth) {
  const markers = Array.from({ length: depth }, (_, i) => (i % 2 === 0 ? "> " : "- ")).join("");
  return `${markers}a\n`;
}

function count(html, tag) {
  return html.split(`<${tag}>`).length - 1;
}

function renderer() {
  return createRenderer({ highlight: fakeHighlighter().highlight });
}

test("a document nested 100 levels deep renders", async () => {
  const render = renderer();
  assert.equal(count(await render(growingQuote(100), "t", colors), "blockquote"), 100);
  assert.equal(count(await render(listChain(100), "t", colors), "ul"), 100);
  assert.match(await render(fenceInListChain(100), "t", colors), /<pre><code>code\n<\/code><\/pre>/);
  const page = await render(mixed(100), "t", colors);
  assert.equal(count(page, "blockquote") + count(page, "ul"), 100);
});

test("a document nested 101 levels deep is refused", async () => {
  const render = renderer();
  for (const source of [growingQuote(101), listChain(101), fenceInListChain(101), mixed(101)]) {
    await assert.rejects(render(source, "t", colors), NestingTooDeep);
  }
});

// Without the limit a quote like this 1,375 lines long ends the process out of memory.
test("much deeper nesting is refused quickly", async () => {
  const render = renderer();
  for (const source of [growingQuote(1500), listChain(400), fenceInListChain(400), mixed(5000)]) {
    const started = performance.now();
    await assert.rejects(render(source, "t", colors), NestingTooDeep);
    assert.ok(performance.now() - started < 2000, `refused after ${performance.now() - started} ms`);
  }
});

// Quotes 100 deep around 10,000 characters: each holds about 1,005,000 characters across its levels.
function wideQuotes(count) {
  return Array.from({ length: count }, () => `${">".repeat(100)} ${"a".repeat(10_000)}\n`).join("\n");
}

test("quotes holding more than 256 million characters across their levels are refused", async () => {
  const render = renderer();
  assert.equal(count(await render(wideQuotes(250), "t", colors), "blockquote"), 25_000);
  await assert.rejects(render(wideQuotes(260), "t", colors), NestingTooDeep);
});

test("renders on one renderer count their characters apart", async () => {
  const render = renderer();
  await Promise.all([render(wideQuotes(200), "t", colors), render(wideQuotes(200), "t", colors)]);
  await render(wideQuotes(200), "t", colors);
});

test("renders running at the same time on one renderer keep their own depth", async () => {
  const render = renderer();
  const [quotes, refused, lists] = await Promise.allSettled([
    render(growingQuote(100), "t", colors),
    render(mixed(101), "t", colors),
    render(listChain(100), "t", colors),
  ]);
  assert.equal(quotes.status, "fulfilled");
  assert.ok(refused.status === "rejected" && refused.reason instanceof NestingTooDeep);
  assert.equal(lists.status, "fulfilled");
  assert.equal(count(await render(mixed(100), "t", colors), "blockquote"), 50);
});
