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

test("code blocks are highlighted one at a time in document order, nested ones included", async () => {
  const calls = [];
  let running = 0;
  async function highlight(code) {
    running += 1;
    calls.push({ code, running });
    await new Promise((resolve) => setTimeout(resolve, 1));
    running -= 1;
    return [{ type: "keyword", start: 0, end: code.length }];
  }
  const body = await renderBody(nestedBlocks, highlight);
  assert.deepEqual(calls, ["one", "two", "three", "four", "five", "six"].map((code) => ({ code, running: 1 })));
  assert.equal(body.match(/<span class="t-keyword">/g).length, 6);
  assert.match(withoutButtons(body), /<div class="markdown-alert-content"><pre><code class="language-js"><span class="t-keyword">four<\/span>/);
});

test("a block whose highlighting fails renders as plain code and the page still renders", async () => {
  async function highlight(code) {
    if (code.startsWith("three")) throw new Error("lexer crashed");
    return [{ type: "keyword", start: 0, end: code.length }];
  }
  const body = await renderBody(nestedBlocks.replace("three", "three <&>"), highlight);
  assert.match(body, /<code class="language-js">three &lt;&amp;&gt;\n<\/code>/);
  assert.equal(body.match(/<span class="t-keyword">/g).length, 5);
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
