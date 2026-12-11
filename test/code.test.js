const assert = require("node:assert/strict");
const { test } = require("node:test");

const { fakeHighlighter, renderBody } = require("./renderer");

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
  assert.match(body, /<div class="markdown-alert-content"><pre><code class="language-js"><span class="t-keyword">four<\/span>/);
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
