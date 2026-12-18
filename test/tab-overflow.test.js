const assert = require("node:assert/strict");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { tabsHtml } = require("../dist/header.js");
const { joinParts } = require("../dist/page-parts.js");
const { INSTALL, showTabs } = require("../dist/page-script.js");
const { createPageRenderer } = require("../dist/render.js");
const { fillBrowserGaps } = require("./browser-gaps");
const { highlight } = require("./mixed");
const { colors } = require("./renderer");

const GAP = 8;
const MORE = 80;

const box = (left, width) => ({ left, right: left + width, width, top: 0, bottom: 32, height: 32 });

// Lays the tab row out as Chromium would: each tab as wide as widths says (100 by default), GAP apart, in a row
// room wide, next to a More button MORE wide.
async function page({ room, widths = {} }) {
  const parts = await createPageRenderer({ highlight })("# A\n", "a.md", colors);
  const { window } = new JSDOM(joinParts(parts), { runScripts: "outside-only" });
  const browser = fillBrowserGaps(window);
  const widthOf = (tab) => widths[tab.textContent] ?? 100;
  const layout = { room };
  window.Element.prototype.getBoundingClientRect = function () {
    if (this.matches("#tmr\\.tabs > ul")) return box(0, layout.room);
    if (this.matches(".more")) return box(0, MORE);
    if (!this.matches("#tmr\\.tabs > ul > li")) return box(0, 0);
    let left = 0;
    for (let before = this.previousElementSibling; before; before = before.previousElementSibling) {
      left += widthOf(before) + GAP;
    }
    return box(left, widthOf(this));
  };
  window.eval(INSTALL);
  const { document } = window;
  const labels = (list) =>
    [...list.querySelectorAll(".tab")].map((tab) =>
      tab.hasAttribute("aria-current") ? `[${tab.textContent}]` : tab.classList.contains("ahead") ? `(${tab.textContent})` : tab.textContent,
    );
  return {
    show: (names, current) => {
      const tab = (label) => ({ label, href: `md://history/${names.indexOf(label)}` });
      const html = tabsHtml({
        older: names.slice(0, current).map(tab),
        current: names[current],
        newer: names.slice(current + 1).map(tab),
      });
      window.eval(showTabs(html));
    },
    row: () => labels(document.querySelector("#tmr\\.tabs > ul")),
    menu: () => labels(document.getElementById("tmr.more")),
    nodes: () => [...document.querySelectorAll("#tmr\\.tabs .tab")],
    menuLinks: () => [...document.querySelectorAll("#tmr\\.more a")].map((link) => link.getAttribute("href")),
    resize: (next) => {
      layout.room = next;
      browser.resize();
    },
    hidden: browser.hidden,
  };
}

test("tabs that all fit stay in the row and leave the More menu empty", async () => {
  const tabs = await page({ room: 316 });
  tabs.show(["a.md", "b.md", "c.md"], 2);
  assert.deepEqual(tabs.row(), ["a.md", "b.md", "[c.md]"]);
  assert.deepEqual(tabs.menu(), []);
});

test("tabs past the first that does not fit next to the More button go to the More menu, in order", async () => {
  const tabs = await page({ room: 315 });
  tabs.show(["a.md", "b.md", "c.md", "d.md"], 0);
  assert.deepEqual(tabs.row(), ["[a.md]", "(b.md)"]);
  assert.deepEqual(tabs.menu(), ["(c.md)", "(d.md)"]);
  assert.deepEqual(tabs.menuLinks(), ["md://history/2", "md://history/3"]);
});

test("a current tab that would land in the menu takes the place of the tabs before it, as many as it needs", async () => {
  const tabs = await page({ room: 400 });
  tabs.show(["a.md", "b.md", "c.md", "d.md", "e.md"], 4);
  assert.deepEqual(tabs.row(), ["a.md", "b.md", "[e.md]"]);
  assert.deepEqual(tabs.menu(), ["c.md", "d.md"]);

  const wide = await page({ room: 400, widths: { "e.md": 200 } });
  wide.show(["a.md", "b.md", "c.md", "d.md", "e.md"], 4);
  assert.deepEqual(wide.row(), ["a.md", "[e.md]"]);
  assert.deepEqual(wide.menu(), ["b.md", "c.md", "d.md"]);
});

test("the documents ahead keep their dimmed tabs in the menu", async () => {
  const tabs = await page({ room: 300 });
  tabs.show(["a.md", "b.md", "c.md", "d.md"], 1);
  assert.deepEqual(tabs.row(), ["a.md", "[b.md]"]);
  assert.deepEqual(tabs.menu(), ["(c.md)", "(d.md)"]);
});

test("when not even the current tab fits beside the More button, it stays alone in the row", async () => {
  const tabs = await page({ room: 150, widths: { "c.md": 200 } });
  tabs.show(["a.md", "b.md", "c.md"], 2);
  assert.deepEqual(tabs.row(), ["[c.md]"]);
  assert.deepEqual(tabs.menu(), ["a.md", "b.md"]);
});

test("a resize fits the tabs again, and closes the menu once nothing is left in it", async () => {
  const tabs = await page({ room: 300 });
  tabs.show(["a.md", "b.md", "c.md", "d.md"], 3);
  assert.deepEqual(tabs.row(), ["a.md", "[d.md]"]);
  tabs.resize(200);
  assert.deepEqual(tabs.row(), ["[d.md]"]);
  assert.deepEqual(tabs.menu(), ["a.md", "b.md", "c.md"]);
  assert.deepEqual(tabs.hidden, []);
  tabs.resize(1000);
  assert.deepEqual(tabs.row(), ["a.md", "b.md", "c.md", "[d.md]"]);
  assert.deepEqual(tabs.menu(), []);
  assert.deepEqual(tabs.hidden, ["tmr.more"]);
});

test("the same tabs again leave their nodes in place, and other tabs are fitted afresh", async () => {
  const tabs = await page({ room: 300 });
  const names = ["a.md", "b.md", "c.md", "d.md"];
  tabs.show(names, 3);
  const before = tabs.nodes();
  tabs.show(names, 3);
  assert.equal(tabs.nodes().length, 4);
  assert.ok(tabs.nodes().every((node, index) => node === before[index]));
  tabs.show(names, 0);
  assert.deepEqual(tabs.row(), ["[a.md]", "(b.md)"]);
  assert.deepEqual(tabs.menu(), ["(c.md)", "(d.md)"]);
});
