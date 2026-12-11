const assert = require("node:assert/strict");
const { test } = require("node:test");

const { diagramImage } = require("../dist/diagram-image.js");

// The SVG an image element shows, decoded from its data URL.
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

test("a root without a usable viewBox stays as it is", () => {
  for (const root of ['<svg width="100%" xmlns="http://www.w3.org/2000/svg">', '<svg viewBox="0 0 0 10" width="5">']) {
    assert.equal(shownSvg(diagramImage(root + body)), root + body);
  }
});

test("a string that does not start with an svg element is not a diagram", () => {
  for (const svg of ["", "<div>x</div>", " <svg></svg>", "<svgx></svgx>", "Syntax error in text", "<svg"]) {
    assert.equal(diagramImage(svg), null, svg);
  }
});
