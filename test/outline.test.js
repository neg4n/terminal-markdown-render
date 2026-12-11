const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

async function page(source) {
  return createRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
}

function controls(html) {
  return /<\/main>([\s\S]*)<\/body>/.exec(html)[1];
}

test("a document with two headings gets an outline button and a popover listing them", async () => {
  const html = await page("## Install\n\ntext\n\n### From npm\n\n## Use a<b & \"quote\"\n");
  const after = controls(html);
  assert.match(after, /^<button class="outline-toggle" popovertarget="tmr\.outline" aria-label="Outline"><svg [\s\S]*?<\/svg><\/button>/);
  const nav = /<nav id="tmr\.outline" class="outline" popover aria-label="Outline"><ul>([\s\S]*)<\/ul><\/nav>$/.exec(after);
  assert.ok(nav, after);
  const entries = [...nav[1].matchAll(/<li class="outline-level-(\d)"><a href="#([^"]*)">([^<]*)<\/a><\/li>/g)].map((match) =>
    match.slice(1),
  );
  assert.deepEqual(entries, [
    ["0", "install", "Install"],
    ["1", "from-npm", "From npm"],
    ["0", "use-ab--quote", "Use a&#60;b &#38; &#34;quote&#34;"],
  ]);
});

test("entries are indented from the shallowest heading, whatever its level", async () => {
  const html = await page("### Deep\n\n#### Deeper\n\n### Deep again\n");
  const levels = [...controls(html).matchAll(/outline-level-(\d)/g)].map((match) => match[1]);
  assert.deepEqual(levels, ["0", "1", "0"]);
});

test("a document with fewer than two headings that have ids has no outline", async () => {
  for (const source of ["just text\n", "# One\n", "# One\n\n# !!!\n"]) {
    assert.equal(controls(await page(source)), "", source);
  }
});

test("the document and its line markers are inside main, the icon definitions before it, the controls after it", async () => {
  const html = await page("# One\n\n# Two\n");
  assert.match(
    html,
    /<body><svg [^>]*><symbol [\s\S]*?<\/svg><main><!--line:1--><h1 id="one">[\s\S]*<!--line:4-->\n?<\/main><button class="outline-toggle"/,
  );
});

test("the outline sits at the top right and scrolls when long", async () => {
  const style = /<style>([\s\S]*)<\/style>/.exec(await page(""))[1];
  assert.match(style, /\.outline-toggle \{ position: fixed; top: 8px; right: 8px;/);
  assert.match(style, /\.outline \{ position: fixed; inset: 44px 8px auto auto;[^}]*max-height: [^;]+; overflow-y: auto;/);
  assert.match(style, /main > :first-child \{ margin-top: 0; \}/);
});
