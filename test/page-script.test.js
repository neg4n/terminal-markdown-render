const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { joinParts } = require("../dist/page-parts.js");
const {
  applyPatch,
  GENERATION,
  generationMeta,
  INSTALL,
  MARKS,
  scrollToLine,
  setGeneration,
  TOP_LINE,
} = require("../dist/page-script.js");
const { planUpdate } = require("../dist/plan.js");
const { createPageRenderer } = require("../dist/render.js");
const { diagram, highlight, SOURCE } = require("./mixed");
const { edit, random, spanningDocument } = require("./page-edits");
const { colors } = require("./renderer");

const README = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");

// A page as the pane shows it, with the app's scripts evaluated in it.
function pageOf(html) {
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  dom.window.scrollTo = () => {};
  dom.window.eval(INSTALL);
  return dom;
}

const mainOf = (dom) => dom.window.document.querySelector("main");
const outlineOf = (dom) => dom.window.document.getElementById("tmr.outline")?.outerHTML ?? null;

// The nodes of each top-level block of the page: those after its marker up to the next marker or the footnotes.
function blockNodes(dom) {
  const groups = [];
  for (const node of mainOf(dom).childNodes) {
    if (node.nodeType === node.COMMENT_NODE && /^line:\d+$/.test(node.data)) groups.push([]);
    else if (node.nodeType === node.ELEMENT_NODE && node.hasAttribute("data-footnotes")) groups.push([]);
    else groups.at(-1)?.push(node);
  }
  return groups;
}

function assertSameNodes(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((node, index) => assert.ok(node === expected[index], "a node of an unchanged block was replaced"));
}

// A paragraph that starts with a tag, which may open or close a raw element that spans paragraphs.
const rawTags = (chunk) => chunk.startsWith("<");

async function patchesTurnPagesIntoFreshPages(source, render, seed, fixed) {
  let parts = await render(source, "doc.md", colors);
  assert.equal(parts.patchable, true);
  let dom = pageOf(joinParts(parts));
  let generation = 1;
  dom.window.eval(setGeneration(generation));
  const next = random(seed);
  let patched = 0;
  for (let round = 0; round < 40; round++) {
    source = edit(source, next, fixed).source;
    const fresh = await render(source, "doc.md", colors);
    const plan = planUpdate(parts, fresh);
    const expected = pageOf(joinParts(fresh));
    if (plan.kind === "patch") {
      const before = blockNodes(dom);
      assert.equal(dom.window.eval(applyPatch(plan.patch, generation, generation + 1)), true);
      generation += 1;
      assert.equal(mainOf(dom).innerHTML, mainOf(expected).innerHTML);
      assert.equal(outlineOf(dom), outlineOf(expected));
      const after = blockNodes(dom);
      const { from, remove } = plan.patch;
      const kept = parts.blocks.length - from - remove;
      for (let index = 0; index < from; index++) assertSameNodes(after[index], before[index]);
      for (let index = 1; index <= kept; index++) {
        assertSameNodes(after[fresh.blocks.length - index], before[parts.blocks.length - index]);
      }
      patched += 1;
    } else {
      dom = expected;
      generation = 1;
      dom.window.eval(setGeneration(generation));
    }
    parts = fresh;
  }
  return patched;
}

test("patches turn the README into the page for each of a run of edits, keeping the nodes of unchanged blocks", async () => {
  const render = createPageRenderer({ highlight });
  assert.ok((await patchesTurnPagesIntoFreshPages(README, render, 1)) >= 25);
});

test("patches turn the mixed document into the page for each of a run of edits", async () => {
  const render = createPageRenderer({ highlight, diagram });
  assert.ok((await patchesTurnPagesIntoFreshPages(SOURCE, render, 2, rawTags)) >= 25);
});

test("patches turn documents with spanning raw elements into the page for each of a run of edits", async () => {
  const render = createPageRenderer({ highlight });
  const next = random(3);
  let patched = 0;
  for (let document = 0; document < 6; document++) {
    patched += await patchesTurnPagesIntoFreshPages(spanningDocument(next), render, 10 + document, rawTags);
  }
  assert.ok(patched >= 150);
});

test("an edit above a spanning raw element that moves its lines replaces it, giving the fresh page", async () => {
  const render = createPageRenderer({ highlight });
  const source = "Intro\n\n<details>\n<summary>S</summary>\n\nInside\n\n</details>\n\nEnd\n";
  const shown = await render(source, "doc.md", colors);
  const fresh = await render(source.replace("Intro", "Intro\n\nMore"), "doc.md", colors);
  const dom = pageOf(joinParts(shown));
  dom.window.eval(setGeneration(1));
  const plan = planUpdate(shown, fresh);
  assert.equal(plan.kind, "patch");
  assert.deepEqual([plan.patch.from, plan.patch.remove], [1, 1]);
  assert.equal(dom.window.eval(applyPatch(plan.patch, 1, 2)), true);
  assert.equal(mainOf(dom).innerHTML, mainOf(pageOf(joinParts(fresh))).innerHTML);
  assert.match(mainOf(dom).innerHTML, /<!--line:8--><p>Inside<\/p>/);
});

test("a patch keeps an open details of an unchanged block open, as the same element", async () => {
  const render = createPageRenderer({ highlight });
  const source = "Intro\n\n<details><summary>S</summary>Body</details>\n\nEnd\n";
  const shown = await render(source, "doc.md", colors);
  const dom = pageOf(joinParts(shown));
  dom.window.eval(setGeneration(3));
  const details = dom.window.document.querySelector("details");
  details.open = true;
  const plan = planUpdate(shown, await render(source.replace("Intro", "Introduction"), "doc.md", colors));
  assert.equal(dom.window.eval(applyPatch(plan.patch, 3, 4)), true);
  assert.equal(dom.window.document.querySelector("details"), details);
  assert.equal(details.open, true);
  assert.match(mainOf(dom).innerHTML, /<p>Introduction<\/p>/);
});

test("a patch for another generation or other markers changes nothing and returns false", async () => {
  const render = createPageRenderer({ highlight });
  const shown = await render("One\n\nTwo\n", "doc.md", colors);
  const fresh = await render("One\n\nTwo more\n", "doc.md", colors);
  const dom = pageOf(joinParts(shown));
  dom.window.eval(setGeneration(5));
  const html = mainOf(dom).innerHTML;
  const { patch } = planUpdate(shown, fresh);
  assert.equal(dom.window.eval(applyPatch(patch, 4, 6)), false);
  assert.equal(dom.window.eval(applyPatch({ ...patch, before: [1, 3, 4, 5] }, 5, 6)), false);
  assert.equal(dom.window.eval(applyPatch({ ...patch, before: [1, 2, 4] }, 5, 6)), false);
  assert.equal(mainOf(dom).innerHTML, html);
  assert.equal(dom.window.eval(applyPatch(patch, 5, 6)), true);
  assert.equal(dom.window.eval(applyPatch(patch, 5, 7)), false);
});

test("a patch that disagrees with the page about its footnotes is refused and leaves the page alone", async () => {
  const render = createPageRenderer({ highlight });
  const plain = await render("One\n\nTwo\n", "doc.md", colors);
  const noted = await render("One\n\nTwo[^1]\n\n[^1]: A note.\n", "doc.md", colors);
  for (const shown of [plain, noted]) {
    const dom = pageOf(joinParts(shown));
    dom.window.eval(setGeneration(1));
    const html = mainOf(dom).innerHTML;
    const { patch } = planUpdate(shown, shown);
    assert.equal(dom.window.eval(applyPatch({ ...patch, notes: !patch.notes }, 1, 2)), false);
    assert.equal(mainOf(dom).innerHTML, html);
    assert.equal(dom.window.eval(applyPatch(patch, 1, 2)), true);
  }
});

test("a patch whose blocks give other markers than it numbers is refused", async () => {
  const render = createPageRenderer({ highlight });
  const shown = await render("One\n\nTwo\n", "doc.md", colors);
  const dom = pageOf(joinParts(shown));
  dom.window.eval(setGeneration(1));
  const { patch } = planUpdate(shown, await render("One\n\nTwo more\n", "doc.md", colors));
  assert.equal(dom.window.eval(applyPatch({ ...patch, lines: [...patch.lines, 9] }), 1, 2), false);
  assert.equal(dom.window.eval(applyPatch({ ...patch, html: `${patch.html}<!--line:3-->` }, 1, 2)), false);
});

test("raw images named after what the page script reads on document leave its functions working", async () => {
  const render = createPageRenderer({ highlight });
  const images = ["head", "querySelector", "createTreeWalker", "documentElement", "getElementById"]
    .map((name) => `<img name="${name}" src="${name}.png">`)
    .join("\n");
  const source = `# Title\n\n${images}\n\n## Part\n\ntext\n`;
  const shown = await render(source, "doc.md", colors);
  const { window } = new JSDOM(joinParts(shown).replace("<head>", `<head>${generationMeta(7)}`), {
    runScripts: "outside-only",
  });
  window.scrollTo = () => {};
  Object.defineProperty(window, "scrollY", { value: 100 });
  window.eval(INSTALL);
  assert.equal(window.eval(GENERATION), 7);
  assert.equal(typeof window.eval(TOP_LINE), "number");
  assert.equal(typeof window.eval(scrollToLine(5)), "number");
  const { patch } = planUpdate(shown, await render(source.replace("text", "more text"), "doc.md", colors));
  assert.equal(window.eval(applyPatch(patch, 7, 8)), true);
  assert.match(window.document.querySelector("main").innerHTML, /more text/);
});

const DETAILS_PAGE =
  "<!doctype html><body><main><!--line:1--><p>a</p><!--line:3--><details><summary>s</summary>" +
  "<!--line:4--><p>hidden</p></details><!--line:6--><p>after</p><!--line:9--></main></body>";

test("the scroll sync's markers skip what checkVisibility says is not shown, though it has a client rect", () => {
  const { window } = pageOf(DETAILS_PAGE);
  // As Chromium lays out the content of a closed details: a rect from its open layout, hidden by content-visibility.
  window.Element.prototype.getClientRects = () => [{}];
  // It answers the same whatever options the script passes.
  window.Element.prototype.checkVisibility = function () {
    return !this.closest("details:not([open]) > :not(summary)");
  };
  const tops = new Map([["a", 10], ["DETAILS", 20], ["hidden", 25], ["after", 30]]);
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: tops.get(this.textContent) ?? tops.get(this.tagName) ?? 0 };
  };
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 500 });
  assert.deepEqual(JSON.parse(window.eval(`JSON.stringify(${MARKS})`)), [
    [1, 10],
    [3, 20, true],
    [6, 30],
    [9, 500],
  ]);
});

test("the scroll sync puts a closed details at the top for the lines it hides, and reads its line there", () => {
  const hidden = Array.from({ length: 10 }, (_, i) => `<!--line:${4 + i}--><p>hidden</p>`).join("");
  const { window } = pageOf(
    `<!doctype html><body><main><!--line:1--><p>a</p><!--line:3--><details><summary>s</summary>${hidden}` +
      "</details><!--line:20--><p>after</p><!--line:30--></main></body>",
  );
  window.Element.prototype.checkVisibility = function () {
    return !this.closest("details:not([open]) > :not(summary)");
  };
  let tops = new Map([["a", 10], ["DETAILS", 100], ["hidden", 110], ["after", 300]]);
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: tops.get(this.textContent) ?? tops.get(this.tagName) ?? 0 };
  };
  let scrolled = 0;
  Object.defineProperty(window, "scrollY", { get: () => scrolled });
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 500 });
  const ys = [];
  window.scrollTo = ({ top }) => ys.push(top);
  for (const line of [3, 4, 8, 13, 19, 20, 25]) window.eval(scrollToLine(line));
  // The lines inside the closed details give its top; the tall block after it still interpolates.
  assert.deepEqual(ys, [100, 100, 100, 100, 100, 300, 400]);

  // The closed details, 24 px high, 20 px above the top, with the block after it right below.
  scrolled = 120;
  tops = new Map([["a", -110], ["DETAILS", -20], ["hidden", -10], ["after", 4]]);
  assert.equal(window.eval(TOP_LINE), 3);
});

test("a page without a main, such as a notice, has no markers, and the scroll scripts do not throw", () => {
  const { window } = pageOf("<!doctype html><body><p>The file does not exist.</p></body>");
  assert.equal(window.eval(`JSON.stringify(${MARKS})`), "[]");
  Object.defineProperty(window, "scrollY", { value: 40 });
  assert.equal(window.eval(TOP_LINE), 1);
  assert.equal(window.eval(scrollToLine(5)), 1);
});

test("the scroll sync's markers skip the content of a closed details and lines that go back", () => {
  const dom = pageOf(
    "<!doctype html><body><main><!--line:1--><p>a</p><!--line:3--><details><summary>s</summary>" +
      "<!--line:4--><p>hidden</p></details><!--line:6--><details open><summary>s</summary><!--line:7--><p>shown</p>" +
      "</details><!--line:2--><p>back</p><!--line:9--></main></body>",
  );
  const { window } = dom;
  const tops = new Map([["a", 10], ["DETAILS", 20], ["shown", 30], ["back", 40]]);
  window.Element.prototype.getClientRects = function () {
    return this.closest("details:not([open]) > :not(summary)") ? [] : [{}];
  };
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: tops.get(this.textContent) ?? tops.get(this.tagName) ?? 0 };
  };
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 500 });
  assert.deepEqual(JSON.parse(window.eval(`JSON.stringify(${MARKS})`)), [
    [1, 10],
    [3, 20, true],
    [6, 20],
    [7, 30],
    [9, 500],
  ]);
});
