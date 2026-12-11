const assert = require("node:assert/strict");
const { test } = require("node:test");

const { parseCopyLink } = require("../dist/copy.js");
const { fakeHighlighter, renderBody, withoutButtons } = require("./renderer");

test("a copy link names its code block", () => {
  assert.deepEqual(parseCopyLink("md://copy/1"), { kind: "block", block: 1 });
  assert.deepEqual(parseCopyLink("md://copy/42"), { kind: "block", block: 42 });
});

test("a copy link that names no block is still a copy link, so it is never navigated to", () => {
  for (const url of ["md://copy/", "md://copy/0", "md://copy/01", "md://copy/x", "md://copy/1/2", "md://copy/1?a", "md://copy/1#a"]) {
    assert.deepEqual(parseCopyLink(url), { kind: "malformed" }, url);
  }
});

test("other URLs are not copy links", () => {
  for (const url of ["md://local/copy/1", "https://copy/1", "file:///copy/1", "#copy", "not a url"]) {
    assert.equal(parseCopyLink(url), null, url);
  }
});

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
