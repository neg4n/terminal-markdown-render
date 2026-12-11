const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

function page(source) {
  return createRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
}

// The ids of the symbols the page defines, in order, and the ids its buttons refer to.
function icons(html) {
  const sprite = /^[\s\S]*<body>(<svg aria-hidden="true" width="0" height="0" style="position: absolute">[\s\S]*?<\/svg>)?<main>/.exec(html);
  assert.ok(sprite, html);
  const defined = [...(sprite[1] ?? "").matchAll(/<symbol id="([^"]+)" viewBox="0 0 16 16"><path /g)].map((match) => match[1]);
  const used = [...html.matchAll(/<svg aria-hidden="true" width="16" height="16"><use href="#([^"]+)"\/><\/svg>/g)].map(
    (match) => match[1],
  );
  return { defined, used };
}

test("each icon a page uses is defined once before main, and every button refers to it", async () => {
  const html = await page("# One\n\n```js\na\n```\n\n## Two\n\n```\nb\n```\n");
  const { defined, used } = icons(html);
  assert.deepEqual(defined, ["tmr.icon-link", "tmr.icon-copy", "tmr.icon-check"]);
  assert.deepEqual(used, [
    "tmr.icon-link",
    "tmr.icon-copy",
    "tmr.icon-check",
    "tmr.icon-link",
    "tmr.icon-copy",
    "tmr.icon-check",
  ]);
  assert.match(html, /<a class="anchor" href="#one" aria-label="Permalink: One"><svg aria-hidden="true" width="16" height="16"><use href="#tmr\.icon-link"\/><\/svg><\/a>/);
  assert.match(
    html,
    /<a class="copy" href="md:\/\/copy\/1" role="button" aria-label="Copy"><span class="copy-icon"><svg [^>]*><use href="#tmr\.icon-copy"\/><\/svg><\/span><span class="copied-icon"><svg [^>]*><use href="#tmr\.icon-check"\/><\/svg><\/span><\/a>/,
  );
});

test("a page defines only the icons it uses", async () => {
  assert.deepEqual(icons(await page("# Only a heading\n")).defined, ["tmr.icon-link"]);
  assert.deepEqual(icons(await page("```\ncode\n```\n")).defined, ["tmr.icon-copy", "tmr.icon-check"]);
  const plain = await page("Just text, and a heading with no id:\n\n# !!!\n");
  assert.deepEqual(icons(plain), { defined: [], used: [] });
  assert.match(plain, /<body><main>/);
});

test("raw HTML cannot take an icon's id", async () => {
  const html = await page('# Title\n\n<div id="tmr.icon-link">x</div>\n');
  assert.equal(html.match(/id="tmr\.icon-link"/g).length, 1);
});

test("the icons take the colour of their button", async () => {
  const style = /<style>([\s\S]*)<\/style>/.exec(await page(""))[1];
  assert.match(style, /\.anchor svg \{ fill: currentColor; \}/);
  assert.match(style, /\.copy svg \{ fill: currentColor; \}/);
});
