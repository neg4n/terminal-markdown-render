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

test("front matter of more than 16,000 characters shows as a yaml code block, not parsed", async () => {
  // 1,600 lines of 10 characters: 16,000 characters of YAML between the dashes.
  const lines = Array.from({ length: 1600 }, (_, index) => `k${String(index).padStart(5, "0")}: v\n`);
  const fits = withoutButtons(await renderBody(`---\n${lines.join("")}---\n# After\n`));
  assert.match(fits, /^<!--line:1--><table><thead><tr><th>k00000<\/th>/);
  assert.match(fits, /\n<!--line:1603--><h1 id="after">/);
  lines[0] = "k00000: vv\n";
  const { highlight, calls } = fakeHighlighter();
  const long = withoutButtons(await renderBody(`---\n${lines.join("")}---\n# After\n`, highlight));
  assert.match(long, /^<!--line:1--><pre><code class="language-yaml"><span class="t-keyword">k00000<\/span>: vv\nk00001: v\n/);
  assert.match(long, /k01599: v\n<\/code><\/pre>\n<!--line:1603--><h1 id="after">/);
  assert.equal(calls.length, 1);
});

test("front matter values show as written", async () => {
  const source = "---\nversion: 1.10\nzip: 01234\nhex: 0x1F\nbig: 12345678901234567890\ne: 1e3\nok: yes\nquoted: 'a''b'\nnone: ~\n---\n";
  const cells = [...(await renderBody(source)).matchAll(/<td><div>([^<]*)<\/div><\/td>/g)].map((match) => match[1]);
  assert.deepEqual(cells, ["1.10", "01234", "0x1F", "12345678901234567890", "1e3", "yes", "a&#39;b", ""]);
});

test("empty front matter shows nothing and keeps the line markers right", async () => {
  const body = await renderBody("---\n---\nText.\n");
  assert.equal(body, "<!--line:3--><p>Text.</p>\n<!--line:4-->");
});

test("dashes after the start of the document are a rule and a heading", async () => {
  const later = withoutButtons(await renderBody("text\n\n---\na: b\n---\n"));
  assert.match(later, /<hr>\n<!--line:4--><h2 id="a-b">a: b<\/h2>/);
  const quoted = withoutButtons(await renderBody("> ---\n> a: b\n> ---\n"));
  assert.match(quoted, /<blockquote>\n<hr>\n<h2 id="a-b">a: b<\/h2>/);
});
