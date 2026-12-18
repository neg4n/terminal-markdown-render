const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { soleTab, tabsHtml } = require("../dist/header.js");
const { joinParts } = require("../dist/page-parts.js");
const {
  applyPatch,
  CLOSE_OUTLINE,
  GENERATION,
  generationMeta,
  INSTALL,
  MARKS,
  scrollToLine,
  setGeneration,
  showTabs,
  TOP_LINE,
} = require("../dist/page-script.js");
const { planUpdate } = require("../dist/plan.js");
const { createPageRenderer } = require("../dist/render.js");
const { fillBrowserGaps } = require("./browser-gaps");
const { diagram, highlight, SOURCE } = require("./mixed");
const { edit, spanningDocument } = require("./page-edits");
const { random } = require("./random");
const { colors } = require("./renderer");

const README = fs.readFileSync(path.join(__dirname, "..", "README.md"), "utf8");

function pageOf(html) {
  const dom = new JSDOM(html, { runScripts: "outside-only" });
  dom.window.scrollTo = () => {};
  fillBrowserGaps(dom.window);
  dom.window.eval(INSTALL);
  return dom;
}

const mainOf = (dom) => dom.window.document.querySelector("main");
const outlineOf = (dom) => dom.window.document.getElementById("tmr.outline")?.outerHTML ?? null;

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

const rawTags = (chunk) => chunk.startsWith("<");

async function patchesTurnPagesIntoFreshPages(source, render, seed, fixed) {
  let parts = await render(source, "doc.md", colors);
  assert.equal(parts.kind, "patchable");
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
      const { firstBlock, removedBlocks } = plan.patch;
      const kept = parts.blocks.length - firstBlock - removedBlocks;
      for (let index = 0; index < firstBlock; index++) assertSameNodes(after[index], before[index]);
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

test("the page API module loads no other module, so its source runs in the page on its own", () => {
  const built = fs.readFileSync(path.join(__dirname, "..", "dist", "page-api.js"), "utf8");
  assert.doesNotMatch(built, /\brequire\(/);
  assert.doesNotMatch(built, /\bimport\b/);
});

test("patches turn the README into the page for each of a run of edits, keeping the nodes of unchanged blocks", async () => {
  const render = createPageRenderer({ highlight });
  assert.ok((await patchesTurnPagesIntoFreshPages(README, render, 1, rawTags)) >= 25);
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

test("patches give the fresh page when two blocks start on the same line", async () => {
  const render = createPageRenderer({ highlight });
  const item = "* \u00a0";
  const versions = [
    `Intro\n\n${item}\n\nEnd\n`,
    `Introduction\n\n${item}\n\nEnd\n`,
    `Introduction\n\n${item}\n\nThe end\n`,
    `Introduction\n\nMore\n\n${item}\n\nThe end\n`,
    `Introduction\n\nMore\n\n${item}x\n\nThe end\n`,
  ];
  let shown = await render(versions[0], "doc.md", colors);
  const dom = pageOf(joinParts(shown));
  dom.window.eval(setGeneration(1));
  for (const [index, source] of versions.slice(1).entries()) {
    const fresh = await render(source, "doc.md", colors);
    const plan = planUpdate(shown, fresh);
    assert.equal(plan.kind, "patch", source);
    assert.equal(dom.window.eval(applyPatch(plan.patch, index + 1, index + 2)), true, source);
    assert.equal(mainOf(dom).innerHTML, mainOf(pageOf(joinParts(fresh))).innerHTML, source);
    shown = fresh;
  }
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
  assert.deepEqual([plan.patch.firstBlock, plan.patch.removedBlocks], [1, 1]);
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
  assert.equal(dom.window.eval(applyPatch({ ...patch, shownLines: [1, 3, 4, 5] }, 5, 6)), false);
  assert.equal(dom.window.eval(applyPatch({ ...patch, shownLines: [1, 2, 4] }, 5, 6)), false);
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
    assert.equal(dom.window.eval(applyPatch({ ...patch, shownHasNotes: !patch.shownHasNotes }, 1, 2)), false);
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
  assert.equal(dom.window.eval(applyPatch({ ...patch, nextLines: [...patch.nextLines, 9] }, 1, 2)), false);
  assert.equal(dom.window.eval(applyPatch({ ...patch, blocksHtml: `${patch.blocksHtml}<!--line:3-->` }, 1, 2)), false);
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

function layOutAsChromium(window, hides, tops) {
  const inClosedDetails = (element) => element.closest("details:not([open]) > :not(summary)") !== null;
  if (hides === "by checkVisibility") {
    window.Element.prototype.getClientRects = () => [{}];
    window.Element.prototype.checkVisibility = function () {
      return !inClosedDetails(this);
    };
  } else {
    window.Element.prototype.getClientRects = function () {
      return inClosedDetails(this) ? [] : [{}];
    };
  }
  let placed = tops;
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: placed.get(this.textContent) ?? placed.get(this.tagName) ?? 0 };
  };
  return (moved) => {
    placed = moved;
  };
}

test("the scroll sync's markers skip what checkVisibility says is not shown, though it has a client rect", () => {
  const { window } = pageOf(DETAILS_PAGE);
  layOutAsChromium(window, "by checkVisibility", new Map([["a", 10], ["DETAILS", 20], ["hidden", 25], ["after", 30]]));
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 500 });
  assert.deepEqual(JSON.parse(window.eval(`JSON.stringify(${MARKS})`)), [
    { line: 1, top: 10, hidesNext: false },
    { line: 3, top: 20, hidesNext: true },
    { line: 6, top: 30, hidesNext: false },
    { line: 9, top: 500, hidesNext: false },
  ]);
});

test("the scroll sync puts a closed details at the top for the lines it hides, and reads its line there", () => {
  const hidden = Array.from({ length: 10 }, (_, i) => `<!--line:${4 + i}--><p>hidden</p>`).join("");
  const { window } = pageOf(
    `<!doctype html><body><main><!--line:1--><p>a</p><!--line:3--><details><summary>s</summary>${hidden}` +
      "</details><!--line:20--><p>after</p><!--line:30--></main></body>",
  );
  const moveTo = layOutAsChromium(
    window,
    "by checkVisibility",
    new Map([["a", 10], ["DETAILS", 100], ["hidden", 110], ["after", 300]]),
  );
  let scrolled = 0;
  Object.defineProperty(window, "scrollY", { get: () => scrolled });
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 500 });
  const ys = [];
  window.scrollTo = ({ top }) => ys.push(top);
  for (const line of [3, 4, 8, 13, 19, 20, 25]) window.eval(scrollToLine(line));
  assert.deepEqual(ys, [100, 100, 100, 100, 100, 300, 400]);

  scrolled = 120;
  moveTo(new Map([["a", -110], ["DETAILS", -20], ["hidden", -10], ["after", 4]]));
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
  layOutAsChromium(window, "by client rects", new Map([["a", 10], ["DETAILS", 20], ["shown", 30], ["back", 40]]));
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 500 });
  assert.deepEqual(JSON.parse(window.eval(`JSON.stringify(${MARKS})`)), [
    { line: 1, top: 10, hidesNext: false },
    { line: 3, top: 20, hidesNext: true },
    { line: 6, top: 20, hidesNext: false },
    { line: 7, top: 30, hidesNext: false },
    { line: 9, top: 500, hidesNext: false },
  ]);
});

function scrollablePage(rootStyle) {
  const blocks = Array.from({ length: 10 }, (_, i) => `<!--line:${1 + 2 * i}--><p>${i}</p>`).join("");
  const { window } = pageOf(
    `<!doctype html><html style="${rootStyle}"><body><main>${blocks}<!--line:21--></main></body></html>`,
  );
  let scrolled = 0;
  const ys = [];
  Object.defineProperty(window, "scrollY", { get: () => scrolled });
  Object.defineProperty(window.document.documentElement, "scrollHeight", { value: 1000 });
  window.Element.prototype.getClientRects = () => [{}];
  window.Element.prototype.getBoundingClientRect = function () {
    return { top: Number(this.textContent) * 100 - scrolled };
  };
  window.scrollTo = ({ top }) => {
    ys.push(top);
    scrolled = top;
  };
  return {
    ys,
    scrollTo: (y) => {
      scrolled = y;
    },
    topLine: () => window.eval(TOP_LINE),
    scrollToLine: (line) => window.eval(scrollToLine(line)),
  };
}

test("under a 50px scroll padding, a scrolled-to line lands at the padding's edge and reads back as the top line", () => {
  const page = scrollablePage("scroll-padding-top: 50px");
  for (const line of [3, 4, 7, 12, 19]) assert.equal(page.scrollToLine(line), line);
  assert.deepEqual(page.ys, [50, 100, 250, 500, 850]);
});

test("under a 50px scroll padding, the top line is the one at the padding's edge, not at the top of the window", () => {
  const padded = scrollablePage("scroll-padding-top: 50px");
  padded.scrollTo(250);
  assert.equal(padded.topLine(), 7);
  const plain = scrollablePage("");
  plain.scrollTo(250);
  assert.equal(plain.topLine(), 6);
});

test("without a scroll padding, a scrolled-to line lands at the top of the window", () => {
  const page = scrollablePage("");
  for (const line of [3, 4, 7, 12, 19]) assert.equal(page.scrollToLine(line), line);
  assert.deepEqual(page.ys, [100, 150, 300, 550, 900]);
});

test("closing the outline hides its popover, and a page without one is left alone", async () => {
  const parts = await createPageRenderer({ highlight })("# A\n\n## B\n", "doc.md", colors);
  const dom = pageOf(joinParts(parts));
  const outline = dom.window.document.getElementById("tmr.outline");
  let hidden = 0;
  outline.hidePopover = () => {
    hidden += 1;
  };
  dom.window.eval(CLOSE_OUTLINE);
  assert.equal(hidden, 1);
  outline.remove();
  assert.doesNotThrow(() => dom.window.eval(CLOSE_OUTLINE));
});

test("showing tabs replaces the tab row, leaves an equal row's nodes in place, and skips a page without one", async () => {
  const parts = await createPageRenderer({ highlight })("# A\n", "a.md", colors);
  const dom = pageOf(joinParts(parts));
  const row = () => dom.window.document.querySelector("#tmr\\.tabs ul");
  const sole = row().firstElementChild;
  dom.window.eval(showTabs(tabsHtml(soleTab("a.md"))));
  assert.ok(row().firstElementChild === sole);
  const trail = tabsHtml({ older: [{ label: "z.md", href: "md://history/0" }], current: "a.md", newer: [] });
  dom.window.eval(showTabs(trail));
  assert.deepEqual([...row().querySelectorAll(".tab")].map((tab) => tab.textContent), ["z.md", "a.md"]);
  row().closest("nav").remove();
  assert.doesNotThrow(() => dom.window.eval(showTabs(trail)));
});
