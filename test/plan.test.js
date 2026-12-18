const assert = require("node:assert/strict");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { BLOCKS, blocksHtml, joinParts, markerHtml, OUTLINE, TAIL } = require("../dist/page-parts.js");
const { applyPatch, INSTALL, setGeneration } = require("../dist/page-script.js");
const { planUpdate } = require("../dist/plan.js");
const { createPageRenderer } = require("../dist/render.js");
const { random } = require("./random");
const { colors, fakeHighlighter } = require("./renderer");

const SHELL = `<!doctype html><html><head></head><body><main>${BLOCKS}${TAIL}</main><nav id="tmr.outline"><ul>${OUTLINE}</ul></nav></body></html>`;
const HTML = ["<p>a</p>\n", "<p>b</p>\n", "<h2>c</h2>\n", "<pre>d</pre>\n", ""];

function parts(blocks, { tail = "", outline = "", shell = SHELL, patchable = true } = {}) {
  let line = 1;
  const numbered = blocks.map((html) => ({ line: (line += 1 + (html.length % 3)), html }));
  return patchable
    ? { kind: "patchable", shell, blocks: numbered, tail: { line: line + 1, html: tail }, outline }
    : { kind: "whole", shell, html: blocksHtml(numbered) + tail, endLine: line + 1, outline };
}

const shownAs = ({ blocks, tail, outline }) => ({
  main: blocksHtml(blocks) + tail.html + markerHtml(tail.line),
  outline,
});

function edited(blocks, next) {
  const result = [...blocks];
  const at = () => Math.floor(next() * (result.length + 1));
  const html = () => HTML[Math.floor(next() * HTML.length)];
  const edits = 1 + Math.floor(next() * 3);
  for (let count = 0; count < edits; count++) {
    const kind = Math.floor(next() * 6);
    if (kind === 0) result.splice(at(), 0, html());
    else if (kind === 1 && result.length > 0) result.splice(Math.min(at(), result.length - 1), 1);
    else if (kind === 2 && result.length > 0) result[Math.min(at(), result.length - 1)] = html();
    else if (kind === 3 && result.length > 0) result.splice(at(), 0, ...result.splice(Math.min(at(), result.length - 1), 1));
    else if (kind === 4 && result.length > 0) {
      const index = Math.min(at(), result.length - 1);
      result.splice(index, 0, result[index]);
    }
  }
  return result;
}

test("a patch turns the page on screen into the new page, for random edits", () => {
  const next = random(7);
  const tails = ["", '<section data-footnotes="">1</section>\n', '<section data-footnotes="">2</section>\n'];
  const outlines = ["", "<li>a</li>", "<li>a</li><li>b</li>"];
  const { window } = new JSDOM(joinParts(parts([], { outline: outlines[0] })), { runScripts: "outside-only" });
  window.eval(INSTALL);
  const main = window.document.querySelector("main");
  const list = window.document.querySelector("ul");
  for (let round = 0; round < 2000; round++) {
    const before = Array.from({ length: Math.floor(next() * 8) }, () => HTML[Math.floor(next() * HTML.length)]);
    const after = edited(before, next);
    const shown = parts(before, { tail: tails[round % 3], outline: outlines[(round >> 3) % 3] });
    const fresh = parts(after, { tail: tails[(round >> 1) % 3], outline: outlines[(round >> 5) % 3] });
    const plan = planUpdate(shown, fresh);
    assert.equal(plan.kind, "patch");
    const page = shownAs(shown);
    main.innerHTML = page.main;
    list.innerHTML = page.outline;
    window.eval(setGeneration(round));
    assert.equal(window.eval(applyPatch(plan.patch, round, round + 1)), true);
    assert.deepEqual({ main: main.innerHTML, outline: list.innerHTML }, shownAs(fresh));
  }
});

test("a patch replaces only the blocks between the longest equal start and end", () => {
  const plan = planUpdate(parts(["a", "b", "c", "d"]), parts(["a", "x", "d"]));
  assert.equal(plan.kind, "patch");
  assert.equal(plan.patch.firstBlock, 1);
  assert.equal(plan.patch.removedBlocks, 2);
  assert.match(plan.patch.blocksHtml, /^<!--line:\d+-->x$/);
});

test("an unchanged page gives a patch that changes nothing but the lines it sets again", () => {
  const shown = parts(["<p>a</p>\n", "<p>a</p>\n"], { tail: "<section data-footnotes></section>\n", outline: "<li></li>" });
  const plan = planUpdate(shown, shown);
  assert.equal(plan.kind, "patch");
  const { firstBlock, removedBlocks, blocksHtml, nextLines, notesHtml, outlineHtml } = plan.patch;
  assert.deepEqual(
    { firstBlock, removedBlocks, blocksHtml, notesHtml, outlineHtml },
    { firstBlock: 2, removedBlocks: 0, blocksHtml: "", notesHtml: null, outlineHtml: null },
  );
  assert.deepEqual(nextLines, [...shown.blocks.map(({ line }) => line), shown.tail.line]);
});

test("a page with another shell or blocks that do not stand alone reloads", () => {
  const shown = parts(["a"], { outline: "<li>a</li>" });
  assert.deepEqual(planUpdate(shown, parts(["b"], { outline: "<li>a</li>", shell: `${SHELL}<svg></svg>` })), {
    kind: "reload",
    because: "the page shell differs",
  });
  const whole = { kind: "reload", because: "a page is one whole document" };
  assert.deepEqual(planUpdate(shown, parts(["b"], { outline: "<li>a</li>", patchable: false })), whole);
  const shownWhole = parts(["a"], { outline: "<li>a</li>", patchable: false });
  assert.deepEqual(planUpdate(shownWhole, parts(["b"], { outline: "<li>a</li>" })), whole);
});

test("a save that adds or removes the second heading patches the outline", async () => {
  const render = createPageRenderer({ highlight: fakeHighlighter().highlight });
  const documents = ["Text\n", "# One\n\nText\n", "# One\n\nText\n\n## Two\n", "# One\n"];
  for (const [index, before] of documents.entries()) {
    const after = documents[(index + 1) % documents.length];
    const shown = await render(before, "doc.md", colors);
    const fresh = await render(after, "doc.md", colors);
    const plan = planUpdate(shown, fresh);
    assert.equal(plan.kind, "patch", `${before} to ${after}`);
    const { window } = new JSDOM(joinParts(shown), { runScripts: "outside-only" });
    window.eval(INSTALL);
    assert.equal(window.eval(applyPatch(plan.patch, 0, 1)), true);
    const expected = new JSDOM(joinParts(fresh)).window.document;
    assert.equal(window.document.body.innerHTML, expected.body.innerHTML, `${before} to ${after}`);
  }
});
