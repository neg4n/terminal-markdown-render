const assert = require("node:assert/strict");
const { test } = require("node:test");

const { diagramImage } = require("../dist/diagram-image.js");

function shownSvg(image) {
  const match = /^<img alt="Mermaid diagram" src="data:image\/svg\+xml;base64,([A-Za-z0-9+/=]*)">$/.exec(image);
  assert.ok(match, image);
  return Buffer.from(match[1], "base64").toString("utf8");
}

const body = '<style>#d{fill:red}</style><g><text>A → B</text></g></svg>';

test("a flowchart's root gets the width and height of its viewBox instead of 100%", () => {
  const root =
    '<svg id="tmr-diagram-1" width="100%" xmlns="http://www.w3.org/2000/svg" class="flowchart" ' +
    'style="max-width: 166.65625px;" viewBox="-8 -8 166.65625 278" role="graphics-document document" ' +
    'aria-roledescription="flowchart-v2">';
  assert.equal(
    shownSvg(diagramImage(root + body)),
    '<svg id="tmr-diagram-1" xmlns="http://www.w3.org/2000/svg" class="flowchart" ' +
      'style="max-width: 166.65625px;" viewBox="-8 -8 166.65625 278" role="graphics-document document" ' +
      'aria-roledescription="flowchart-v2" width="166.65625" height="278">' +
      body,
  );
});

test("a root with a height, a comma-separated viewBox and a > in a value is sized from the viewBox", () => {
  const root =
    '<svg aria-roledescription="sequence" aria-label="a > b" viewBox="-50,-10,450,259" ' +
    "style='max-width: 450px;' height='65' xmlns=\"http://www.w3.org/2000/svg\" width=\"100%\" id=\"tmr-diagram-2\">";
  assert.equal(
    shownSvg(diagramImage(root + body)),
    '<svg aria-roledescription="sequence" aria-label="a > b" viewBox="-50,-10,450,259" ' +
      "style='max-width: 450px;' xmlns=\"http://www.w3.org/2000/svg\" id=\"tmr-diagram-2\" width=\"450\" height=\"259\">" +
      body,
  );
});

test("a root without a viewBox stays as it is", () => {
  const root = '<svg width="100%" xmlns="http://www.w3.org/2000/svg">';
  assert.equal(shownSvg(diagramImage(root + body)), root + body);
});

test("a viewBox of decimal numbers sizes the root, in any of their written forms", () => {
  const root = '<svg viewBox="-1.5e1 +2 1E2 .5">';
  assert.match(shownSvg(diagramImage(root + body)), /^<svg viewBox="-1.5e1 \+2 1E2 .5" width="100" height="0.5">/);
});

test("a viewBox that is not four decimal numbers with a positive finite size is not a diagram", () => {
  const viewBoxes = ["0 0 0x10 0x10", "0 0 0 10", "0 0 10 -1", "0 0 1e999 10", "0 0 10", "0 0 10 10 10", "0 0 10px 10"];
  for (const viewBox of [...viewBoxes, "0 0 Infinity 10", "0 0 NaN 10", "0 0  10", ",0 0 10 10", "0 0 1_0 10"]) {
    assert.equal(diagramImage(`<svg viewBox="${viewBox}">${body}`), null, viewBox);
  }
});

test("a string that does not start with an svg element is not a diagram", () => {
  for (const svg of ["", "<div>x</div>", " <svg></svg>", "<svgx></svgx>", "Syntax error in text", "<svg"]) {
    assert.equal(diagramImage(svg), null, svg);
  }
});

test("a root with an attribute value in no quotes is not XML, so it is not a diagram", () => {
  for (const root of ['<svg viewBox=0,0,5,6 width="5" height="6">', '<svg viewBox="0 0 5 6" class=flowchart>']) {
    assert.equal(diagramImage(root + body), null, root);
  }
});
