const assert = require("node:assert/strict");
const { test } = require("node:test");

const { likelyNeeds } = require("../dist/code-fences.js");
const { createRenderer } = require("../dist/render.js");
const { colors } = require("./renderer");

async function asked(source) {
  let highlight = false;
  let diagram = false;
  const render = createRenderer({
    highlight: async (codes) => ((highlight ||= codes.length > 0), codes.map(() => [])),
    diagram: async () => ((diagram = true), null),
  });
  await render(source, "t", colors);
  return { highlight, diagram };
}

const documents = {
  "a fence in a numbered list with two spaces before the language": "1. ```  js\n   let a = 1;\n   ```\n",
  "a tilde fence in a quote": "> ~~~js\n> let a = 1;\n> ~~~\n",
  "a quote without a space after the marker": ">```js\n>let a = 1;\n>```\n",
  "a diagram in a list": "- ```mermaid\n  graph TD; A-->B\n  ```\n",
  "a fence in a quote in a list": "- > ```js\n  > let a = 1;\n  > ```\n",
  "a fence indented four spaces under a numbered item": "10. item\n\n    ```js\n    let a = 1;\n    ```\n",
  "a character reference in the language": "```&#109;ermaid\ngraph TD; A-->B\n```\n",
};

for (const [name, source] of Object.entries(documents)) {
  test(`the early scan expects every window the render asks for: ${name}`, async () => {
    const needs = likelyNeeds(source);
    const used = await asked(source);
    assert.ok(used.highlight || used.diagram, "the document needs a window");
    if (used.highlight) assert.equal(needs.highlight, true, "the highlighter");
    if (used.diagram) assert.equal(needs.diagram, true, "the diagram window");
  });
}

test("the early scan expects no window for a document without code", () => {
  assert.deepEqual(likelyNeeds("# Title\n\n- a list\n> a quote\n\n    indented text\n"), { highlight: false, diagram: false });
});
