const assert = require("node:assert/strict");
const { test } = require("node:test");

const { fakeHighlighter, renderBody, withoutButtons } = require("./renderer");

test("a fenced block with a language is painted with the highlighter's spans", async () => {
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody("```js\nconst a = 1 < 2;\n```\n", highlight);
  assert.deepEqual(calls, ["const a = 1 < 2;"]);
  assert.match(body, /<code class="language-js"><span class="t-keyword">const<\/span> a = 1 &#60; 2;\n<\/code>/);
});

test("a fenced block without a language is not highlighted", async () => {
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody("```\nconst a = 1;\n```\n", highlight);
  assert.deepEqual(calls, []);
  assert.match(body, /<pre><code>const a = 1;\n<\/code><\/pre>/);
});

test("a fenced block in a plain-text language is not highlighted", async () => {
  const { highlight, calls } = fakeHighlighter();
  await renderBody("```text\nconst a = 1;\n```\n", highlight);
  assert.deepEqual(calls, []);
});

const nestedBlocks = [
  "```js\none\n```",
  "- item\n\n  ```js\n  two\n  ```",
  "> quote\n>\n> ```js\n> three\n> ```",
  "> [!NOTE]\n> ```js\n> four\n> ```",
  "> [!TIP]\n> - item\n>\n>   ```js\n>   five\n>   ```",
  "```js\nsix\n```",
].join("\n\n");

test("the code blocks of a document, nested ones included, go to the highlighter in one call in document order", async () => {
  const batches = [];
  async function highlight(codes) {
    batches.push(codes);
    return codes.map((code) => [{ type: "keyword", start: 0, end: code.length }]);
  }
  const body = await renderBody(nestedBlocks, highlight);
  assert.deepEqual(batches, [["one", "two", "three", "four", "five", "six"]]);
  assert.equal(body.match(/<span class="t-keyword">/g).length, 6);
  assert.match(withoutButtons(body), /<div class="markdown-alert-content"><pre><code class="language-js"><span class="t-keyword">four<\/span>/);
});

test("when the highlighter fails, every block renders as plain code and the page still renders", async () => {
  async function highlight() {
    throw new Error("lexer crashed");
  }
  const body = await renderBody(nestedBlocks.replace("three", "three <&>"), highlight);
  assert.match(body, /<code class="language-js">three &lt;&amp;&gt;\n<\/code>/);
  assert.match(body, /<code class="language-js">six\n<\/code>/);
  assert.doesNotMatch(body, /<span class="t-/);
});

test("a highlighter that throws before it returns, or returns no promise, leaves the code plain", async () => {
  const highlighters = [
    () => {
      throw new Error("lexer crashed");
    },
    (codes) => codes.map(() => []),
  ];
  for (const highlight of highlighters) {
    const body = await renderBody("```js\na <&> b\n```\n", highlight);
    assert.match(body, /<code class="language-js">a &(?:lt|#60);&(?:amp|#38);&(?:gt|#62); b\n<\/code>/);
  }
});

test("a block the highlighter gives no spans renders as escaped code", async () => {
  const body = await renderBody("```js\na <&> b\n```\n\n```js\nc\n```\n", async (codes) => codes.map(() => []));
  assert.match(body, /<code class="language-js">a &#60;&#38;&#62; b\n<\/code>/);
  assert.match(body, /<code class="language-js">c\n<\/code>/);
});

test("the same code in two blocks is sent once and painted in both", async () => {
  const { highlight, batches } = fakeHighlighter();
  const body = await renderBody("```js\nsame\n```\n\n```ts\nsame\n```\n", highlight);
  assert.deepEqual(batches, [["same"]]);
  assert.equal(body.match(/<span class="t-keyword">same<\/span>/g).length, 2);
});

const patch = [
  "diff --git a/x.js b/x.js",
  "index 1a2b..3c4d 100644",
  "--- a/x.js",
  "+++ b/x.js",
  "@@ -1,3 +1,3 @@ start",
  " same <line>",
  "-old & gone",
  "+new",
].join("\n");

test("a diff block colours each line by its first characters and is not highlighted", async () => {
  const { highlight, calls } = fakeHighlighter();
  const body = await renderBody("```diff\n" + patch + "\n```\n", highlight);
  assert.deepEqual(calls, []);
  const lines = /<code class="language-diff">([\s\S]*?)<\/code>/.exec(body)[1].split("\n");
  assert.deepEqual(lines, [
    '<span class="t-meta">diff --git a/x.js b/x.js</span>',
    '<span class="t-meta">index 1a2b..3c4d 100644</span>',
    '<span class="t-meta">--- a/x.js</span>',
    '<span class="t-meta">+++ b/x.js</span>',
    '<span class="t-hunk">@@ -1,3 +1,3 @@ start</span>',
    " same &#60;line&#62;",
    '<span class="t-deleted">-old &#38; gone</span>',
    '<span class="t-inserted">+new</span>',
    "",
  ]);
});

test("a patch block keeps the text of its source", async () => {
  const body = await renderBody("```patch\n" + patch + "\n```\n");
  const code = /<code class="language-patch">([\s\S]*?)<\/code>/.exec(body)[1];
  const text = code.replace(/<[^>]*>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  assert.equal(text, patch + "\n");
});

async function codeClasses(source, highlight) {
  const { parse } = require("parse5");
  const classes = [];
  const visit = (node) => {
    if (node.tagName === "code") classes.push(node.attrs.find(({ name }) => name === "class")?.value);
    for (const child of node.childNodes ?? []) visit(child);
  };
  visit(parse(await renderBody(source, highlight)));
  return classes;
}

test("a code block's class is the first word of its info string, with character references decoded", async () => {
  const cases = {
    "a&#32;copied": "language-a",
    'js title="x"': "language-js",
    "js\tx": "language-js",
    JS: "language-JS",
    "a&quot;b c": 'language-a"b',
    "a&lt;b&#x3e; c": "language-a<b>",
    "a&amp;#32;copied": "language-a&#32;copied",
    "\\&#109;ath": "language-&#109;ath",
    "a\\_b\\\\": "language-a_b\\",
  };
  for (const [info, expected] of Object.entries(cases)) {
    assert.deepEqual(await codeClasses("```" + info + "\nx\n```\n"), [expected], info);
  }
});

test("mermaid, math and diff blocks are found by the decoded first word", async () => {
  const { highlight, calls } = fakeHighlighter();
  const math = await renderBody("```&#109;ath\nx\n```\n", highlight);
  assert.match(math, /<div class="math-block"><span class="katex-display">/);
  const diff = await renderBody("```&#100;iff&#9;x\n+a\n```\n", highlight);
  assert.match(diff, /<code class="language-diff"><span class="t-inserted">\+a<\/span>/);
  const drawn = [];
  const { createRenderer } = require("../dist/render.js");
  const { colors } = require("./renderer");
  const render = createRenderer({
    highlight,
    diagram: async (code) => {
      drawn.push(code);
      return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>';
    },
  });
  await render("```MERMAID&#32;x\ngraph TD\n```\n", "t", colors);
  assert.deepEqual(drawn, ["graph TD"]);
  assert.deepEqual(calls, []);
});

test("an escaped ampersand in an info string starts no character reference", async () => {
  const body = await renderBody("```\\&#109;ath\nx\n```\n", fakeHighlighter().highlight);
  assert.match(body, /^<!--line:1--><div class="code-block"><pre><code class="language-&#38;#109;ath">/);
  assert.doesNotMatch(body, /katex/);
});
