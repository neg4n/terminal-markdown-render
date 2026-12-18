const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

function page(source) {
  return createRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
}

function icons(html) {
  const sprite = /^[\s\S]*<body>(<svg aria-hidden="true" width="0" height="0" style="position: absolute">[\s\S]*?<\/svg>)?<div class="box">/.exec(html);
  assert.ok(sprite, html);
  const defined = [...(sprite[1] ?? "").matchAll(/<symbol id="([^"]+)" viewBox="0 0 16 16"><path /g)].map((match) => match[1]);
  const used = [...html.matchAll(/<svg aria-hidden="true" width="16" height="16"><use href="#([^"]+)"\/><\/svg>/g)].map(
    (match) => match[1],
  );
  return { defined, used };
}

test("each icon is defined once before the header, and every button refers to it", async () => {
  const html = await page("# One\n\n```js\na\n```\n\n## Two\n\n```\nb\n```\n");
  const { defined, used } = icons(html);
  assert.deepEqual(defined, ["tmr.icon-link", "tmr.icon-copy", "tmr.icon-check", "tmr.icon-file", "tmr.icon-triangle-down", "tmr.icon-filter"]);
  assert.deepEqual(used, [
    "tmr.icon-file",
    "tmr.icon-triangle-down",
    "tmr.icon-filter",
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

test("a page defines every icon whether it uses it or not, so its shell does not change with its blocks", async () => {
  const all = ["tmr.icon-link", "tmr.icon-copy", "tmr.icon-check", "tmr.icon-file", "tmr.icon-triangle-down", "tmr.icon-filter"];
  assert.deepEqual(icons(await page("# Only a heading\n")).defined, all);
  assert.deepEqual(icons(await page("```\ncode\n```\n")).defined, all);
  assert.deepEqual(icons(await page("Just text, and a heading with no id:\n\n# !!!\n")), {
    defined: all,
    used: ["tmr.icon-file", "tmr.icon-triangle-down", "tmr.icon-filter"],
  });
});

test("raw HTML cannot take the id or name of an icon, the outline, the tabs or the More menu, however it spells it", async () => {
  const spellings = [
    "tmr.icon-link",
    "&#116;mr.icon-link",
    "&#116mr.icon-link",
    "&#x74;mr.outline",
    "&#X74mr.outline",
    "tmr&#46;icon-copy",
    "tmr&period;outline",
    "&#x0074;&#x006d;&#x0072;&#x002e;icon-check",
    "tmr.tabs",
    "&#116;mr.tabs",
    "tmr.more",
  ];
  for (const spelling of spellings) {
    for (const attribute of ["id", "name"]) {
      const html = await page(`<div ${attribute}="${spelling}" title="kept">x</div>\n`);
      assert.match(html, /<div title="kept">x<\/div>/, `${attribute}="${spelling}"`);
    }
  }
});

test("raw HTML keeps an id that only looks like a reserved one", async () => {
  for (const id of ["&#116;mr-icon-link", "tmr", "xtmr.outline", "&amp;tmr.outline"]) {
    const html = await page(`<div id="${id}">x</div>\n`);
    assert.match(html, new RegExp(`<div id="${id}">x</div>`), id);
  }
});

test("every icon a page draws is in its sprite", async () => {
  const documents = [
    "",
    "# Heading\n",
    "```\ncode\n```\n",
    "# One\n\n```js\na\n```\n\n## Two\n\n> [!NOTE]\n> An alert\n\n```\nb\n```\n",
    '<div id="tmr.icon-copy">raw</div>\n\n# !!!\n',
  ];
  for (const source of documents) {
    const html = await page(source);
    const sprite = /<body>(<svg [^>]*>(?:<symbol [\s\S]*?<\/symbol>)+<\/svg>)<div class="box">/.exec(html);
    assert.ok(sprite, source);
    const symbols = new Set([...sprite[1].matchAll(/<symbol id="([^"]+)"/g)].map((match) => match[1]));
    for (const [, id] of html.matchAll(/<use href="#([^"]+)"/g)) assert.ok(symbols.has(id), `${source}: ${id}`);
  }
});
