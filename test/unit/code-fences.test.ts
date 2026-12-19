import { expect, it } from "vitest";

import { likelyNeeds } from "../../src/code-fences";
import { createRenderer } from "../../src/render";
import { COLORS } from "./page";

// The app starts the highlighting and diagram windows early from likelyNeeds, so it must expect every window
// the render then asks for.
async function asked(source: string) {
  let highlight = false;
  let diagram = false;
  const render = createRenderer({
    highlight: async (codes) => ((highlight ||= codes.length > 0), codes.map(() => [])),
    diagram: async () => ((diagram = true), null),
  });
  await render(source, "t", COLORS);
  return { highlight, diagram };
}

it.each([
  ["a fence with a language", "```js\nlet a;\n```\n", { highlight: true, diagram: false }],
  ["a diagram", "```mermaid\ngraph TD; A-->B\n```\n", { highlight: false, diagram: true }],
  ["a tilde fence in a quote", "> ~~~js\n> let a;\n> ~~~\n", { highlight: true, diagram: false }],
  ["a numbered list fence with spaces before the language", "1. ```  js\n   let a;\n   ```\n", { highlight: true, diagram: false }],
  ["a fence in a quote in a list", "- > ```js\n  > let a;\n  > ```\n", { highlight: true, diagram: false }],
  ["a character reference in the language", "```&#109;ermaid\ngraph TD; A-->B\n```\n", { highlight: true, diagram: true }],
  ["plain, diff and math fences", "```text\na\n```\n\n```diff\n+a\n```\n\n```math\nx\n```\n", { highlight: false, diagram: false }],
  ["no code", "# Title\n\ntext\n", { highlight: false, diagram: false }],
])("expects the windows %s needs", async (_name, source, needs) => {
  expect(likelyNeeds(source)).toEqual(needs);
  const used = await asked(source);
  if (used.highlight) expect(needs.highlight).toBe(true);
  if (used.diagram) expect(needs.diagram).toBe(true);
});
