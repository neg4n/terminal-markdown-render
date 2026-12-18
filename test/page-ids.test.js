const assert = require("node:assert/strict");
const { test } = require("node:test");

const { slugify } = require("../dist/markdown.js");
const { isPageId, OUTLINE_ID, TABS_ID } = require("../dist/page-ids.js");
const { createRenderer } = require("../dist/render.js");
const { random } = require("./random");
const { colors, fakeHighlighter } = require("./renderer");

async function pageIds() {
  const source = "# One\n\n## Two\n\n### Three\n\n```js\nx\n```\n";
  const html = await createRenderer({ highlight: fakeHighlighter().highlight })(source, "test", colors);
  return [...new Set([...html.matchAll(/\bid="([^"]*)"/g)].map((match) => match[1]).filter(isPageId))];
}

const PIECES = ["tmr.", "TMR.", "tmr", ".", "..", "-", " ", "_", "outline", "tabs", "icon-link", "Ⅰ", "é", "١", "́", "🙂", "a.b"];

function randomText(next) {
  const pick = (list) => list[Math.floor(next() * list.length)];
  let text = "";
  const count = 1 + Math.floor(next() * 6);
  for (let index = 0; index < count; index++) {
    text += next() < 0.6 ? pick(PIECES) : String.fromCodePoint(Math.floor(next() * 0x3000));
  }
  return text;
}

test("a page has its own ids: the outline, the tabs and every icon", async () => {
  const ids = await pageIds();
  assert.ok(ids.includes(OUTLINE_ID), ids.join(" "));
  assert.ok(ids.includes(TABS_ID), ids.join(" "));
  assert.ok(ids.length >= 6, ids.join(" "));
});

test("no heading slug is one of the page's own ids", async () => {
  for (const id of await pageIds()) {
    assert.equal(isPageId(slugify(id)), false, id);
    assert.equal(isPageId(slugify(id.toUpperCase())), false, id);
  }
  const next = random(47);
  for (let index = 0; index < 20_000; index++) {
    const text = randomText(next);
    assert.equal(isPageId(slugify(text)), false, JSON.stringify(text));
  }
});
