const assert = require("node:assert/strict");
const { test } = require("node:test");

const { fakeHighlighter, renderBody, withoutButtons } = require("./renderer");

test("front matter shows as a table of keys and values, lists and mappings as nested tables", async () => {
  const source = "---\ntitle: Example <b>\ntags: [a, b]\nauthor:\n  name: X\n---\n\n# After\n";
  const body = withoutButtons(await renderBody(source));
  const table =
    "<table><thead><tr><th>title</th><th>tags</th><th>author</th></tr></thead><tbody><tr>" +
    "<td><div>Example &#60;b&#62;</div></td>" +
    "<td><table><tbody><tr><td><div>a</div></td><td><div>b</div></td></tr></tbody></table></td>" +
    "<td><table><thead><tr><th>name</th></tr></thead><tbody><tr><td><div>X</div></td></tr></tbody></table></td>" +
    "</tr></tbody></table>";
  assert.ok(body.startsWith(`<!--line:1-->${table}\n<!--line:8--><h1 id="after">After</h1>`), body);
  assert.doesNotMatch(body, /<hr>/);
});

test("the block after a four-line front matter gets its line marker", async () => {
  const body = await renderBody("---\na: 1\nb: 2\n---\nNext paragraph.\n");
  assert.match(body, /<\/table>\n<!--line:5--><p>Next paragraph.<\/p>/);
});

test("front matter that is not a YAML mapping shows as a yaml code block", async () => {
  const { highlight, calls } = fakeHighlighter();
  const broken = withoutButtons(await renderBody("---\na: [1\n---\n# Title\n", highlight));
  assert.match(broken, /^<!--line:1--><pre><code class="language-yaml"><span class="t-keyword">a<\/span>: \[1\n<\/code><\/pre>\n<!--line:4--><h1/);
  assert.deepEqual(calls, ["a: [1"]);
  const scalar = await renderBody("---\njust text\n---\n");
  assert.match(scalar, /<code class="language-yaml"><span class="t-keyword">just<\/span> text\n<\/code>/);
});

test("dashes after the start of the document are a rule and a heading", async () => {
  const later = withoutButtons(await renderBody("text\n\n---\na: b\n---\n"));
  assert.match(later, /<hr>\n<!--line:4--><h2 id="a-b">a: b<\/h2>/);
  const quoted = withoutButtons(await renderBody("> ---\n> a: b\n> ---\n"));
  assert.match(quoted, /<blockquote>\n<hr>\n<h2 id="a-b">a: b<\/h2>/);
});
