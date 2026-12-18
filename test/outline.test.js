const assert = require("node:assert/strict");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { createPageRenderer, createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

async function page(source) {
  return createRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
}

const styleOf = (html) => /<style>([\s\S]*)<\/style>/.exec(html)[1];

function header(html) {
  return /<header class="box-header">([\s\S]*)<\/header><main>/.exec(html)[1];
}

function entries(html) {
  const nav = /<nav id="tmr\.outline" class="outline" popover aria-label="Outline"><label class="outline-filter">[\s\S]*?<\/label><ul>([\s\S]*?)<\/ul><\/nav>/.exec(header(html));
  assert.ok(nav, header(html));
  return [...nav[1].matchAll(/<li class="outline-level-(\d)"><a href="#([^"]*)">([^<]*)<\/a><\/li>/g)].map((match) =>
    match.slice(1),
  );
}

test("the header holds an outline button and a popover listing the headings", async () => {
  const html = await page("## Install\n\ntext\n\n### From npm\n\n## Use a<b & \"quote\"\n");
  assert.match(header(html), /<button class="outline-toggle" popovertarget="tmr\.outline" aria-label="Outline"><svg [\s\S]*?<\/svg><\/button><nav id="tmr\.outline"/);
  assert.deepEqual(entries(html), [
    ["2", "install", "Install"],
    ["3", "from-npm", "From npm"],
    ["2", "use-ab--quote", "Use a&#60;b &#38; &#34;quote&#34;"],
  ]);
});

test("entries are indented by their heading level, as GitHub does, whatever the shallowest heading", async () => {
  assert.deepEqual(
    entries(await page("### Deep\n\n#### Deeper\n\n### Deep again\n")).map(([level]) => level),
    ["3", "4", "3"],
  );
  const { document } = new JSDOM(await page("")).window;
  const rules = [...document.querySelector("style").sheet.cssRules];
  const paddingOf = (selector) => rules.findLast((rule) => rule.selectorText === selector)?.style.paddingLeft;
  const indents = [1, 2, 3, 4, 5, 6].map(
    (level) => paddingOf(`.outline-level-${level} a[href]`) ?? paddingOf(".outline a[href]"),
  );
  assert.deepEqual(indents, ["8px", "24px", "40px", "56px", "72px", "88px"]);
});

test("a document with fewer than two headings keeps the outline in the page and hides its button", async () => {
  const shells = new Set();
  for (const source of ["just text\n", "# One\n", "# One\n\n# !!!\n", "# One\n\n## Two\n"]) {
    const parts = await createPageRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
    shells.add(parts.shell);
  }
  assert.equal(shells.size, 1);
  assert.deepEqual(entries(await page("just text\n")), []);
  assert.deepEqual(entries(await page("# One\n\n# !!!\n")), [["1", "one", "One"]]);
  assert.match(styleOf(await page("")), /\.box-header:not\(:has\(\.outline li \+ li\)\) \.outline-toggle \{ display: none; \}/);
});

test("the outline opens under its button, right-aligned, and scrolls when long", async () => {
  const style = styleOf(await page(""));
  assert.match(style, /\.outline-toggle \{[^}]*anchor-name: --tmr-outline;/);
  assert.match(
    style,
    /\.outline \{ position-anchor: --tmr-outline; inset: auto; top: anchor\(bottom\); right: anchor\(right\); margin: 4px 0 0;[^}]*min-width: 256px;[^}]*max-height: calc\(100vh - 66px\); overflow-y: auto;/,
  );
});

test("the entry of the section being read is marked as the reader scrolls", async () => {
  const style = styleOf(await page(""));
  assert.match(style, /\.outline ul \{ scroll-target-group: auto;/);
  assert.match(style, /\.outline a\[href\]:target-current \{ font-weight: 600; \}/);
  assert.match(style, /\.outline li:has\(> a:target-current\)::before \{[^}]*width: 4px;[^}]*background: #0000ff;/);
});
