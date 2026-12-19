import { expect, it } from "vitest";

import { createRenderer } from "../../src/render";
import { COLORS, parse } from "./page";

const colouredSpans = (doc: Document) =>
  [...doc.querySelectorAll("pre code span")].map((span) => [span.className, span.textContent]);

it("colours code with the highlighter's spans, keeping the text as written", async () => {
  // The highlighter marks the first word of each block as a keyword.
  const render = createRenderer({
    highlight: async (codes) => codes.map((code) => [{ type: "keyword", start: 0, end: code.indexOf(" ") }]),
  });
  const doc = parse(await render("```js\nconst a = '<b>';\n```\n", "t", COLORS));
  expect(colouredSpans(doc)).toEqual([["t-keyword", "const"]]);
  expect(doc.querySelector("pre code")?.textContent).toBe("const a = '<b>';\n");
});

it("shows the code uncoloured when the highlighter fails", async () => {
  const render = createRenderer({ highlight: async () => Promise.reject(new Error("window gone")) });
  const doc = parse(await render("```js\nconst a;\n```\n", "t", COLORS));
  expect(colouredSpans(doc)).toEqual([]);
  expect(doc.querySelector("pre code")?.textContent).toBe("const a;\n");
});

it("colours diff lines by their kind without a highlighter", async () => {
  const render = createRenderer({ highlight: async () => Promise.reject(new Error("not asked")) });
  const doc = parse(await render("```diff\n--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new\n same\n```\n", "t", COLORS));
  expect(colouredSpans(doc)).toEqual([
    ["t-meta", "--- a"],
    ["t-meta", "+++ b"],
    ["t-hunk", "@@ -1 +1 @@"],
    ["t-deleted", "-old"],
    ["t-inserted", "+new"],
  ]);
});
