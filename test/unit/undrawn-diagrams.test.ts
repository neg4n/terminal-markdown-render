import { expect, it } from "vitest";

import type { Diagram } from "../../src/drawings";
import { joinParts } from "../../src/page-parts";
import { createPageRenderer } from "../../src/render";
import { COLORS } from "./page";

const SOURCE = "```mermaid\ngraph TD; A-->B\n```\n";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>';

async function page(diagram: Diagram, diagramMs: number): Promise<string> {
  const render = createPageRenderer({ highlight: async (codes) => codes.map(() => []), diagram });
  return joinParts(await render(SOURCE, "a.md", COLORS, { waits: { highlightMs: 0, diagramMs } }));
}

// The stylesheet hides that source for a second, so that it does not flash before the diagram.
it("marks the source of a diagram that is still being drawn", async () => {
  expect(await page(() => new Promise(() => {}), 1)).toContain('<div class="code-block drawing">');
});

it("shows the source of a diagram that cannot be drawn as code", async () => {
  expect(await page(async () => null, 1000)).toContain('<div class="code-block">');
});

it("shows a diagram that was drawn in time", async () => {
  const html = await page(async () => SVG, 1000);
  expect(html).toContain('<div class="mermaid">');
  expect(html).not.toContain('class="code-block');
});
