const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter, fileUrl } = require("./renderer");

test("the page styles keys, disclosures, definition lists, marks, aligned images and nested lists", async () => {
  const html = await createRenderer({ highlight: fakeHighlighter().highlight, fileUrl })("", "test", colors);
  const style = /<style>([\s\S]*)<\/style>/.exec(html)[1];
  const selectors = ["kbd", "summary", "dt", "dd", "mark", 'img[align="left"]', 'img[align="right"]', "ol ol", "ol ol ol"];
  for (const selector of selectors) {
    const rule = new RegExp(`(?:^|[\\s,;}])${selector.replace(/[[\]"]/g, "\\$&")} \\{`);
    assert.match(style, rule, selector);
  }
});

test("images that are top-level raw HTML stack as blocks, as GitHub's paragraphs do", async () => {
  const renderer = createRenderer({ highlight: fakeHighlighter().highlight, fileUrl });
  const html = await renderer('<img src="a.png" alt="a">\n<img src="b.png" alt="b">\n', "test", colors);
  assert.match(html, /<body><main><!--line:1--><img src="a.png" alt="a">\n<img src="b.png" alt="b">/);
  assert.match(/<style>([\s\S]*)<\/style>/.exec(html)[1], /\smain > img \{ display: block;/);
});
