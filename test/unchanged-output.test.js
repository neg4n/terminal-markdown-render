const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { createRenderer } = require("../dist/render.js");
const { comparable, diagram, highlight, SOURCE } = require("./mixed");
const { colors } = require("./renderer");

// The page the mixed document rendered to before the performance work, so a change that should not change the markup
// is checked against the page itself.
const EXPECTED = fs.readFileSync(path.join(__dirname, "fixtures", "mixed.html"), "utf8");

test("the mixed document renders to the page captured before, on a first and a repeated render", async () => {
  const render = createRenderer({ highlight, diagram });
  assert.equal(comparable(await render(SOURCE, "mixed.md", colors)), EXPECTED);
  assert.equal(comparable(await render(SOURCE, "mixed.md", colors)), EXPECTED);
});

