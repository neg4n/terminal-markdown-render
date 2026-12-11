const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Marked } = require("marked");

const { renderBody } = require("./renderer");

test("a textarea in prose is escaped and the page after it stays outside it", async () => {
  const body = await renderBody("Use a <textarea> for long input.\n\n## Next section\n\nMore text.\n");
  assert.match(body, /<p>Use a &lt;textarea> for long input.<\/p>\n<!--line:3--><h2 id="next-section">/);
  assert.match(body, /<!--line:5--><p>More text.<\/p>/);
  assert.doesNotMatch(body, /<textarea/i);
});

test("every tag GitHub disallows is escaped, opening and closing, in any case", async () => {
  const names = ["title", "textarea", "style", "xmp", "iframe", "noembed", "noframes", "script", "plaintext"];
  const source = names.map((name) => `<${name}>x</${name}>`).join(" ") + "\n";
  const body = await renderBody(source);
  for (const name of names) assert.ok(body.includes(`&lt;${name}>x&lt;/${name}>`), name);
});

test("disallowed tags are escaped in block HTML too", async () => {
  const body = await renderBody("<STYLE>p { color: red }</STYLE>\n\n<div>\n<script >alert(1)</script >\n</div>\n");
  assert.ok(body.includes("&lt;STYLE>p { color: red }&lt;/STYLE>"));
  assert.ok(body.includes("&lt;script >alert(1)&lt;/script >"));
  assert.doesNotMatch(body, /<(style|script)/i);
});

test("a self-closing or unfinished disallowed tag is escaped", async () => {
  const body = await renderBody("<div>\n<iframe/>\n</div>\n\nend <xmp\n");
  assert.ok(body.includes("&lt;iframe/>"));
  assert.doesNotMatch(body, /<xmp/);
});

test("tags whose names only start with a disallowed name are not escaped", async () => {
  const body = await renderBody("a <styles>b</styles> <textareas>c</textareas>\n");
  assert.match(body, /<p>a b c<\/p>/);
});

test("allowed raw HTML is left alone", async () => {
  const body = await renderBody("<details>\n<summary>More</summary>\n\nText <kbd>Ctrl</kbd>\n</details>\n");
  assert.ok(body.includes("<details>\n<summary>More</summary>"));
  assert.ok(body.includes("<kbd>Ctrl</kbd>"));
});

test("a disallowed tag in a code span or fence is shown as code", async () => {
  const body = await renderBody("`<script>`\n\n```\n<style>\n```\n");
  assert.match(body, /<code>&lt;script&gt;<\/code>/);
  assert.match(body, /<pre><code>&lt;style&gt;\n<\/code><\/pre>/);
});

test("tags inside inline kbd, code and pre keep only what GitHub keeps", async () => {
  const cases = [
    ['Press <kbd><img/src="x"/onerror="alert(1)"></kbd> now', '<p>Press <kbd><img src="x"></kbd> now</p>'],
    [
      "x <kbd><style/x>.copy{position:fixed;inset:0;opacity:0}</style/x>Enter</kbd>",
      "<p>x <kbd>.copy{position:fixed;inset:0;opacity:0}Enter</kbd></p>",
    ],
    ['x <kbd><meta/http-equiv="refresh"/content="0;url=md&colon;//copy/1"></kbd>', "<p>x <kbd></kbd></p>"],
    ["x <code><style/x>main{display:none}</style/x></code> y", "<p>x <code>main{display:none}</code> y</p>"],
    ['x <pre><a/href="#a"/style="position:fixed">.</a/x></pre>', '<p>x <pre><a href="#a">.</a></pre></p>'],
  ];
  for (const [source, html] of cases) assert.ok((await renderBody(`${source}\n`)).includes(html), source);
});

test("escaped text outside raw HTML renders as marked renders it", async () => {
  const source =
    "Tom &amp; Jerry & co < 3 &copy; \\<b> `a &amp; <b>` [x &amp; <y](https://e.com) *a &lt; b* **&quot;q&quot;**\n";
  const expected = new Marked({ gfm: true }).parse(source).trim();
  assert.ok((await renderBody(source)).includes(expected));
});
