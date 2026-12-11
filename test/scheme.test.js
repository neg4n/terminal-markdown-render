const assert = require("node:assert/strict");
const { test } = require("node:test");

const { colorScheme } = require("../dist/scheme.js");
const { colors, fakeHighlighter, fileUrl } = require("./renderer");
const { createRenderer } = require("../dist/render.js");

test("a dark terminal background is the dark scheme, a light one the light scheme", () => {
  assert.equal(colorScheme([0, 0, 0, 255]), "dark");
  assert.equal(colorScheme([40, 44, 52, 255]), "dark");
  assert.equal(colorScheme([255, 255, 255, 255]), "light");
  assert.equal(colorScheme([253, 246, 227, 255]), "light");
});

test("a mid grey counts by luminance, not by the average of its channels", () => {
  // Relative luminance 0.216 and 0.153: on either side of the 0.18 where black and white text contrast equally.
  assert.equal(colorScheme([128, 128, 128, 255]), "light");
  assert.equal(colorScheme([110, 110, 110, 255]), "dark");
  // Pure blue averages 85 but its luminance is 0.07.
  assert.equal(colorScheme([0, 0, 255, 255]), "dark");
});

async function style(scheme) {
  const html = await createRenderer({ highlight: fakeHighlighter().highlight, fileUrl })("", "test", { ...colors, scheme });
  return /<style>([\s\S]*)<\/style>/.exec(html)[1];
}

test("the page declares the terminal's scheme and hides images meant for the other one", async () => {
  const dark = await style("dark");
  assert.match(dark, /:root \{ color-scheme: dark; \}/);
  assert.match(dark, /img\[src\$="#gh-light-mode-only"\] \{ display: none; \}/);
  assert.doesNotMatch(dark, /gh-dark-mode-only/);

  const light = await style("light");
  assert.match(light, /:root \{ color-scheme: light; \}/);
  assert.match(light, /img\[src\$="#gh-dark-mode-only"\] \{ display: none; \}/);
  assert.doesNotMatch(light, /gh-light-mode-only/);
});

test("a theme-only image keeps its fragment in the page, so the stylesheet can match it", async () => {
  const html = await createRenderer({ highlight: fakeHighlighter().highlight, fileUrl })(
    "![dark](https://example.com/d.png#gh-dark-mode-only)\n\n<img src=\"l.png#gh-light-mode-only\">\n",
    "test",
    colors,
  );
  assert.match(html, /<img src="https:\/\/example.com\/d.png#gh-dark-mode-only"/);
  assert.match(html, /<img src="l.png#gh-light-mode-only"/);
});
