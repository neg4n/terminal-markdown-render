import * as fc from "fast-check";
import { expect, it } from "vitest";

import { NestingTooDeep } from "../../src/nesting";
import { COLORS, ids, inPageLinks, main, parse, plainRenderer } from "./page";

const render = plainRenderer();

// Pieces that reach the renderer's riskier paths: headings, footnotes, raw HTML with ids and handlers, URLs.
const piece = fc.constantFrom(
  "# A", "## A", "# fn-a", "[^a]", "[^a]: note", "[^b]: ", "![x [^a]](y.png)", "<b id=\"fn-a\">", "<b id=\"a\">",
  "<li id=\"fnref-a\">", "<table>", "<pre>", "</div>", "<div>", "> ", "- ", "1. ", "```", "$$", "$x$", "---",
  ":smile:", "| a |\n|---|", "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "[l](javascript:alert(1))",
  "<a href=\"jAvAsCrIpT:alert(1)\">", "<svg><script>alert(1)</script></svg>", "<iframe>", "\n", "\n\n", " ", "x",
);
const documents = fc.oneof(fc.string(), fc.array(fc.oneof(piece, fc.string({ maxLength: 4 })), { maxLength: 40 }).map((parts) => parts.join("")));

// Checks the page a document renders to. A document refused as nested too deeply has no page to check.
async function checkPage(source: string, check: (doc: Document) => void): Promise<void> {
  let html: string;
  try {
    html = await render(source, "t", COLORS);
  } catch (error) {
    if (error instanceof NestingTooDeep) return;
    throw error;
  }
  check(parse(html));
}

// Hundreds of renders: seconds on a slow CI runner with coverage on.
const PROPERTY_MS = 60_000;

// Raw HTML may repeat an id on its own, and a browser clones an unclosed <b id> into the next block, so the
// contract covers the ids the page links to: headings, footnotes and references.
it("renders any document without throwing, and every in-page link has exactly one target", async () => {
  await fc.assert(
    fc.asyncProperty(documents, (source) =>
      checkPage(source, (doc) => {
        const pageIds = ids(doc);
        for (const target of inPageLinks(doc)) {
          expect(pageIds.filter((id) => id === target), target).toHaveLength(1);
        }
      }),
    ),
    { numRuns: 300 },
  );
}, PROPERTY_MS);

it("never puts executable script on the page", async () => {
  await fc.assert(
    fc.asyncProperty(documents, (source) =>
      checkPage(source, (doc) => {
        const body = main(doc);
        expect(body.querySelectorAll("script, iframe, object, embed")).toHaveLength(0);
        for (const element of body.querySelectorAll("*")) {
          for (const { name, value } of element.attributes) {
            expect(name).not.toMatch(/^on/i);
            expect(value.replace(/[\s\u0000-\u001f]/g, "")).not.toMatch(/^javascript:/i);
          }
        }
      }),
    ),
    { numRuns: 300 },
  );
}, PROPERTY_MS);
