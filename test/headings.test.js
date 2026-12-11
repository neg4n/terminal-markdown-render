const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter, fileUrl, renderBody, withoutButtons } = require("./renderer");

test("a heading gets its slug as id", async () => {
  const body = withoutButtons(await renderBody("## Getting Started, Fast!\n"));
  assert.match(body, /<h2 id="getting-started-fast">Getting Started, Fast!<\/h2>/);
});

test("a heading with an id ends in a labelled link to itself with the link icon", async () => {
  const body = await renderBody('## Say "hi" & a < b\n');
  const heading = /<h2 id="say-hi--a--b">Say &quot;hi&quot; &amp; a &lt; b(<a [^>]*>)(<svg [\s\S]*?<\/svg>)<\/a><\/h2>/.exec(body);
  assert.ok(heading, body);
  assert.equal(heading[1], '<a class="anchor" href="#say-hi--a--b" aria-label="Permalink: Say &#34;hi&#34; &#38; a &#60; b">');
  assert.match(heading[2], /aria-hidden="true"/);
});

test("a heading without an id has no permalink", async () => {
  const body = await renderBody("# !!!\n");
  assert.equal(body, "<!--line:1--><h1>!!!</h1>\n<!--line:2-->");
});

test("the permalink sits in the left gutter and shows on hover or focus", async () => {
  const html = await createRenderer({ highlight: fakeHighlighter().highlight, fileUrl })("", "test", colors);
  const style = /<style>([\s\S]*)<\/style>/.exec(html)[1];
  assert.match(style, /\.anchor\[href\] \{ position: absolute; left: -24px;[^}]*opacity: 0;/);
  assert.match(style, /h2:hover > \.anchor/);
  assert.match(style, /\.anchor:focus-visible \{ opacity: 1; \}/);
});

test("a repeated heading gets a numbered id", async () => {
  const body = await renderBody("# Usage\n\n# Usage\n\n# Usage\n");
  const ids = [...body.matchAll(/<h1 id="([^"]*)">/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["usage", "usage-1", "usage-2"]);
});

test("a heading without letters or digits gets no id, and later ones are numbered as on GitHub", async () => {
  const body = await renderBody("# !!!\n\n# !!!\n\n# 😀\n\n# Usage\n");
  const headings = [...body.matchAll(/<h1( id="[^"]*")?>/g)].map((match) => match[0]);
  assert.deepEqual(headings, ["<h1>", '<h1 id="-1">', '<h1 id="-2">', '<h1 id="usage">']);
});

test("raw HTML tags add nothing to a heading's id, label or outline entry, and emoji show as emoji", async () => {
  const source = '## <a name="install"></a>Install\n\n## <code>foo()</code> API\n\n## :rocket: Features\n';
  const html = await createRenderer({ highlight: fakeHighlighter().highlight, fileUrl })(source, "test", colors);
  const headings = [...html.matchAll(/<h2 id="([^"]*)">[\s\S]*?aria-label="Permalink: ([^"]*)"/g)];
  assert.deepEqual(
    headings.map((match) => [match[1], match[2]]),
    [
      ["install", "Install"],
      ["foo-api", "foo() API"],
      ["rocket-features", "🚀 Features"],
    ],
  );
  const entries = [...html.matchAll(/<li class="outline-level-0"><a href="#([^"]*)">([^<]*)<\/a>/g)];
  assert.deepEqual(
    entries.map((match) => [match[1], match[2]]),
    [
      ["install", "Install"],
      ["foo-api", "foo() API"],
      ["rocket-features", "🚀 Features"],
    ],
  );
});

test("each document numbers its headings from scratch", async () => {
  await renderBody("# Usage\n");
  const body = await renderBody("# Usage\n");
  assert.match(body, /<h1 id="usage">/);
});
