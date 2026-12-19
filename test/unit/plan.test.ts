import * as fc from "fast-check";
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

import { joinParts } from "../../src/page-parts";
import { applyPatch, INSTALL } from "../../src/page-script";
import { planUpdate } from "../../src/plan";
import { createPageRenderer } from "../../src/render";
import { COLORS } from "./page";

const render = createPageRenderer({ highlight: async (codes) => codes.map(() => []) });
const withoutStyle = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/, "");

// No math: the first formula adds KaTeX's stylesheet to the page shell, and a new shell reloads.
const block = fc.constantFrom("# One", "## Two", "Text", "More text[^n]", "[^n]: a note", "- a\n- b", "```\ncode\n```", "> quote");
const documents = fc.array(block, { maxLength: 8 }).map((blocks) => blocks.join("\n\n") + "\n");

// A save is shown by patching the page on screen. The patched page must be the page a fresh load would show.
it("patches the page on screen into the page of the saved document", async () => {
  await fc.assert(
    fc.asyncProperty(documents, documents, async (before, after) => {
      const shown = await render(before, "doc.md", COLORS);
      const fresh = await render(after, "doc.md", COLORS);
      const plan = planUpdate(shown, fresh);
      expect(plan.kind).toBe("patch");
      if (plan.kind !== "patch") return;
      const { window } = new JSDOM(withoutStyle(joinParts(shown)), { runScripts: "outside-only" });
      try {
        window.eval(INSTALL);
        expect(window.eval(applyPatch(plan.patch, 0, 1))).toBe(true);
        const expected = new JSDOM(withoutStyle(joinParts(fresh))).window;
        expect(window.document.body.innerHTML).toBe(expected.document.body.innerHTML);
        expected.close();
      } finally {
        window.close();
      }
    }),
    { numRuns: 100 },
  );
}, 60_000);

it("reloads a page whose raw HTML is unbalanced instead of patching it", async () => {
  const shown = await render("Text\n", "doc.md", COLORS);
  const fresh = await render("<div>\n\n*a*</b>\n\nText\n", "doc.md", COLORS);
  expect(planUpdate(shown, fresh).kind).toBe("reload");
});
