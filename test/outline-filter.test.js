const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { userData } = require("./fake-electron");
const { joinParts } = require("../dist/page-parts.js");
const { INSTALL } = require("../dist/page-script.js");
const { createPageRenderer } = require("../dist/render.js");
const { startApp } = require("./pane-page");
const { colors, fakeHighlighter } = require("./renderer");

const render = createPageRenderer({ highlight: fakeHighlighter().highlight });

const NAMES = ["Install", "Usage", "Keys", "Query syntax", "Themes", "Editors", "Diagrams", "Math", "FAQ"];
const MANY = NAMES.map((name, index) => `${index === 0 ? "#" : "##"} ${name}\n\nText.\n`).join("\n");

async function pageOf(source) {
  const dom = new JSDOM(joinParts(await render(source, "doc.md", colors)), { runScripts: "outside-only" });
  dom.window.eval(INSTALL);
  return dom;
}

const fieldOf = (dom) => dom.window.document.getElementById("tmr.outline-filter");

function filter(dom, text) {
  const field = fieldOf(dom);
  field.value = text;
  field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

const shown = (dom) =>
  [...dom.window.document.querySelectorAll("#tmr\\.outline li")].filter((li) => !li.hidden).map((li) => li.textContent);

// jsdom has no popovers and keeps a closed one's field from taking focus, so opening drops the attribute.
function open(dom) {
  const outline = dom.window.document.getElementById("tmr.outline");
  outline.dispatchEvent(new dom.window.ToggleEvent("beforetoggle", { oldState: "closed", newState: "open" }));
  outline.removeAttribute("popover");
}


test("the outline has a filter field labelled as on GitHub, with a filter icon", async () => {
  const dom = await pageOf(MANY);
  const field = fieldOf(dom);
  assert.equal(field.getAttribute("placeholder"), "Filter headings");
  assert.equal(field.getAttribute("aria-label"), "Filter headings");
  assert.equal(field.closest("label").querySelector("use").getAttribute("href"), "#tmr.icon-filter");
  assert.ok(dom.window.document.getElementById("tmr.icon-filter"), "the sprite defines the filter icon");
  assert.equal(field.closest("nav"), dom.window.document.getElementById("tmr.outline"));
});

test("the field shows from eight headings and is in the page, hidden, below that", async () => {
  const style = (dom) => dom.window.document.querySelector("style").textContent;
  const few = await pageOf("# One\n\n## Two\n");
  assert.ok(fieldOf(few), "the field is in a page with two headings");
  assert.match(style(few), /\.outline:not\(:has\(li:nth-child\(8\)\)\) \.outline-filter \{ display: none; \}/);
  for (const [source, count] of [
    ["# One\n\n## Two\n", 2],
    [NAMES.slice(0, 7).map((name) => `## ${name}\n`).join("\n"), 7],
    [NAMES.slice(0, 8).map((name) => `## ${name}\n`).join("\n"), 8],
  ]) {
    const { document } = (await pageOf(source)).window;
    assert.equal(document.querySelector(".outline li:nth-child(8)") !== null, count >= 8, `${count} headings`);
  }
});

test("typing keeps only entries that contain the text, in any case, and clearing shows them all", async () => {
  const dom = await pageOf(MANY);
  assert.deepEqual(shown(dom), NAMES);
  filter(dom, "e");
  assert.deepEqual(shown(dom), ["Usage", "Keys", "Query syntax", "Themes", "Editors"]);
  filter(dom, "QUERY");
  assert.deepEqual(shown(dom), ["Query syntax"]);
  filter(dom, "ry sy");
  assert.deepEqual(shown(dom), ["Query syntax"]);
  filter(dom, "nothing like it");
  assert.deepEqual(shown(dom), []);
  filter(dom, "");
  assert.deepEqual(shown(dom), NAMES);
});

test("opening the outline again starts with an empty filter", async () => {
  const dom = await pageOf(MANY);
  filter(dom, "math");
  assert.deepEqual(shown(dom), ["Math"]);
  open(dom);
  assert.equal(fieldOf(dom).value, "");
  assert.deepEqual(shown(dom), NAMES);
});

const file = path.join(userData, "README.md");
fs.writeFileSync(file, MANY);
const app = startApp(file);

test("a save keeps the filter and applies it to the new outline", async () => {
  await app.show();
  filter(app.dom, "s");
  assert.deepEqual(shown(app.dom), ["Install", "Usage", "Keys", "Query syntax", "Themes", "Editors", "Diagrams"]);
  const saved = `${MANY}\n## Shortcuts\n\n## Help\n`;
  assert.deepEqual(await app.save(saved), { reloads: 0, patches: 1 });
  assert.equal(fieldOf(app.dom).value, "s");
  assert.deepEqual(shown(app.dom), [
    "Install",
    "Usage",
    "Keys",
    "Query syntax",
    "Themes",
    "Editors",
    "Diagrams",
    "Shortcuts",
  ]);
});
