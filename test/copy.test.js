const assert = require("node:assert/strict");
const { test } = require("node:test");

const { fakeHighlighter, renderBody, withoutButtons } = require("./renderer");

const document = [
  "```js\nconst a = 1;\n```",
  "```\nplain <text>\n```",
  "> ```diff\n> +added\n> ```",
  "    indented\n    code",
].join("\n\n");

function copyLinks(body) {
  return [...body.matchAll(/<\/pre><a class="copy" href="([^"]*)" role="button" aria-label="Copy">/g)].map((match) => match[1]);
}

test("every code block has a copy button after its pre, numbered in document order", async () => {
  const body = await renderBody(document);
  assert.equal(body.match(/<div class="code-block"><pre>/g).length, 4);
  assert.deepEqual(copyLinks(body), ["md://copy/1", "md://copy/2", "md://copy/3", "md://copy/4"]);
});

test("each document numbers its code blocks from 1", async () => {
  await renderBody(document);
  assert.deepEqual(copyLinks(await renderBody("```\nx\n```\n")), ["md://copy/1"]);
});

test("the wrapper leaves the code block itself as it was", async () => {
  const { highlight } = fakeHighlighter();
  const body = withoutButtons(await renderBody(document, highlight));
  assert.match(body, /<pre><code class="language-js"><span class="t-keyword">const<\/span> a = 1;\n<\/code><\/pre>/);
  assert.match(body, /<pre><code>plain &lt;text&gt;\n<\/code><\/pre>/);
  assert.match(body, /<pre><code class="language-diff"><span class="t-inserted">\+added<\/span>\n<\/code><\/pre>/);
  assert.match(body, /<pre><code>indented\ncode\n<\/code><\/pre>/);
});
