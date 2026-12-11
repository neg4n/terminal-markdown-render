const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

// Renders the named documents in a new process. The first entry is the state before any render.
function renderInNewProcess(names) {
  const output = execFileSync(process.execPath, [path.join(__dirname, "lazy-modules-child.js"), ...names], {
    encoding: "utf8",
    timeout: 15_000,
  });
  return JSON.parse(output);
}

const PACKAGES = { math: "katex", emoji: "gemoji", html: "htmlparser2", frontmatter: "yaml", settled: "parse5" };

// The page of each document as a new process renders it once it has loaded all the packages: it renders each
// document once to load them, and then each again.
function pagesWithEverythingLoaded() {
  const names = Object.keys(PACKAGES);
  const [, ...results] = renderInNewProcess([...names, ...names]);
  assert.deepEqual(results[names.length - 1].loaded, Object.values(PACKAGES).sort());
  return new Map(names.map((name, index) => [name, results[names.length + index].page]));
}

test("loading the renderer and rendering a plain document loads none of the packages loaded on first use", () => {
  const [before, plain] = renderInNewProcess(["plain"]);
  assert.deepEqual(before.loaded, []);
  assert.deepEqual(plain.loaded, []);
  assert.match(plain.page, /<h1 id="plain">Plain<a /);
});

test("a document whose `<` are in code and links but not in raw HTML loads no HTML package", () => {
  const [, angles] = renderInNewProcess(["angles"]);
  assert.deepEqual(angles.loaded, []);
  assert.match(angles.page, /<code>a &lt; b<\/code>, <a href="https:\/\/example.com">https:\/\/example.com<\/a>/);
  assert.match(angles.page, /3 &lt; 5 and a &lt;-- arrow/);
});

test("each document loads what it needs when it comes, and renders as in a process that has everything", () => {
  const orders = [
    ["math", "emoji", "html", "settled", "frontmatter"],
    ["frontmatter", "html", "settled", "emoji", "math"],
  ];
  const expected = pagesWithEverythingLoaded();
  for (const order of orders) {
    const [, ...results] = renderInNewProcess(order);
    const wanted = new Set();
    for (const [index, name] of order.entries()) {
      wanted.add(PACKAGES[name]);
      assert.deepEqual(results[index].loaded, [...wanted].sort(), `${order} at ${name}`);
      assert.equal(results[index].page, expected.get(name), `${order} at ${name}`);
    }
  }
});

test("the mixed document renders to its captured page as the first render of a new process", () => {
  const [, mixed] = renderInNewProcess(["mixed"]);
  assert.equal(mixed.page, fs.readFileSync(path.join(__dirname, "fixtures", "mixed.html"), "utf8"));
  assert.deepEqual(mixed.loaded, ["gemoji", "htmlparser2", "katex", "yaml"]);
});
