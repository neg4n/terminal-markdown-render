const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

test("the page styles keys, disclosures, definition lists, marks, aligned images and nested lists", async () => {
  const html = await createRenderer(fakeHighlighter().highlight)("", "test", colors);
  const style = /<style>([\s\S]*)<\/style>/.exec(html)[1];
  const selectors = ["kbd", "summary", "dt", "dd", "mark", 'img[align="left"]', 'img[align="right"]', "ol ol", "ol ol ol"];
  for (const selector of selectors) {
    const rule = new RegExp(`(?:^|[\\s,;}])${selector.replace(/[[\]"]/g, "\\$&")} \\{`);
    assert.match(style, rule, selector);
  }
});
