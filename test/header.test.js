const assert = require("node:assert/strict");
const { test } = require("node:test");

const { JSDOM } = require("jsdom");

const { soleTab, tabsHtml } = require("../dist/header.js");
const { createPageRenderer, createRenderer } = require("../dist/render.js");
const { colors, fakeHighlighter } = require("./renderer");

const render = createRenderer({ highlight: fakeHighlighter().highlight });

function tabsOf(html) {
  const { document } = new JSDOM(`<ul>${html}</ul>`).window;
  return [...document.querySelectorAll(".tab")].map((tab) => ({
    label: tab.textContent,
    href: tab.getAttribute("href"),
    current: tab.getAttribute("aria-current") === "page",
    ahead: tab.classList.contains("ahead"),
    icon: tab.querySelector("use")?.getAttribute("href") ?? null,
  }));
}

test("the header names the file in one selected tab with a file icon", async () => {
  const { document } = new JSDOM(await render("# Title\n", "README <draft>.md", colors)).window;
  const tabs = document.getElementById("tmr.tabs");
  assert.equal(tabs.closest("header"), document.querySelector(".box > header.box-header"));
  assert.equal(tabs.getAttribute("aria-label"), "Documents");
  assert.deepEqual(tabsOf(tabs.querySelector("ul").innerHTML), [
    { label: "README <draft>.md", href: null, current: true, ahead: false, icon: "#tmr.icon-file" },
  ]);
});

test("tabs list the documents in order, with only the current one selected and not a link, and those ahead dimmed", () => {
  const html = tabsHtml({
    older: [{ label: "README.md", href: "md://history/0" }],
    current: "guide.md",
    newer: [{ label: "a&b.md", href: 'md://history/2?"' }],
  });
  assert.deepEqual(tabsOf(html), [
    { label: "README.md", href: "md://history/0", current: false, ahead: false, icon: "#tmr.icon-file" },
    { label: "guide.md", href: null, current: true, ahead: false, icon: "#tmr.icon-file" },
    { label: "a&b.md", href: 'md://history/2?"', current: false, ahead: true, icon: "#tmr.icon-file" },
  ]);
  assert.equal(tabsHtml(soleTab("guide.md")), tabsHtml({ older: [], current: "guide.md", newer: [] }));
});

test("the header holds an empty More menu, opened by a More button with a triangle", async () => {
  const { document } = new JSDOM(await render("# Title\n", "doc.md", colors)).window;
  const toggle = document.querySelector("#tmr\\.tabs .more-toggle");
  const menu = document.getElementById("tmr.more");
  assert.equal(toggle.textContent, "More items");
  assert.equal(toggle.querySelector(".sr-only").textContent, " items");
  assert.equal(toggle.querySelector("use").getAttribute("href"), "#tmr.icon-triangle-down");
  assert.equal(toggle.getAttribute("popovertarget"), menu.id);
  assert.ok(menu.hasAttribute("popover"));
  assert.equal(menu.closest("nav").id, "tmr.tabs");
  assert.equal(menu.querySelector("ul").children.length, 0);
});

test("saves of one file keep the page shell, header included, so they patch", async () => {
  const renderParts = createPageRenderer({ highlight: fakeHighlighter().highlight });
  const sources = ["", "# One\n", "# One\n\n## Two\n\n```js\nx\n```\n", "Text[^1]\n\n[^1]: note\n"];
  const shells = new Set();
  for (const source of sources) shells.add((await renderParts(source, "doc.md", colors)).shell);
  assert.equal(shells.size, 1);
  assert.notEqual((await renderParts("", "other.md", colors)).shell, [...shells][0]);
});

test("the header sticks to the top of a centred box whose text column is 860px wide", async () => {
  const style = /<style>([\s\S]*)<\/style>/.exec(await render("", "doc.md", colors))[1];
  assert.match(style, /html \{ scroll-padding-top: 50px; \}/);
  assert.match(style, /\.box \{ max-width: 924px; margin: 0 auto; border: 1px solid #444444; border-radius: 6px; overflow: clip; \}/);
  assert.match(style, /\smain \{ padding: 32px; \}/);
  assert.match(
    style,
    /\.box-header \{ position: sticky; top: 0; z-index: 1; display: flex; align-items: center; min-height: 48px; padding-right: 8px; background: #000000; border-bottom: 1px solid #444444; \}/,
  );
  assert.match(style, /\.tab\[aria-current\] \{ font-weight: 600; \}/);
  assert.doesNotMatch(style, /\.tabs \{[^}]*overflow/);
  assert.match(style, /\.tabs > ul > li:only-child \{ flex: 0 1 auto; min-width: 0; \}/);
  assert.match(style, /\.tab > span \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(style, /\.tab\.ahead \{ color: #888888; \}/);
  assert.match(style, /\.tab\[aria-current\]::after \{[^}]*height: 2px; background: #0000ff; \}/);
  assert.match(style, /@media \(width < 48rem\) \{[^}]*\} \.tab svg \{ display: none; \} \}/);
});
