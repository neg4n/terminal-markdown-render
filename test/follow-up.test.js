const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, pane, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Title\n");
const app = startApp(file);

const page = () => app.dom.window.document;
const isDrawing = (script) => script.includes("mermaid.render(");
const images = () => page().querySelectorAll("main div.mermaid img").length;
// What the page's first diagram shows: the SVG of its image, or its source as code.
function diagram() {
  const src = page().querySelector("main div.mermaid img")?.getAttribute("src");
  if (src) return Buffer.from(src.replace(/^data:image\/svg\+xml;base64,/, ""), "base64").toString("utf8");
  return `code: ${page().querySelector("main code.language-mermaid")?.textContent}`;
}

// Shows `content` as a document of its own, so each test starts from a page that just loaded.
async function open(name, content) {
  const target = path.join(userData, name);
  fs.writeFileSync(target, content);
  pane.navigate(urlOf(target));
  await app.show(target);
  return target;
}

// Records each value `read` gives while `during` runs, sampled every millisecond.
async function seenDuring(read, during) {
  const seen = new Set([read()]);
  const sample = setInterval(() => seen.add(read()), 1);
  try {
    await during();
  } finally {
    clearInterval(sample);
  }
  seen.add(read());
  return [...seen];
}

test("diagrams drawn one after another appear one after another", async () => {
  const draws = [];
  hidden.gate = (script) => (isDrawing(script) ? new Promise((release) => draws.push(release)) : undefined);
  await open("three.md", "# Three\n\n```mermaid\ngraph A\n```\n\n```mermaid\ngraph B\n```\n\n```mermaid\ngraph C\n```\n");
  assert.equal(images(), 0);
  for (let drawn = 1; drawn <= 3; drawn++) {
    assert.ok(await until(() => draws.length === drawn), `diagram ${drawn} is being drawn`);
    draws[drawn - 1]();
    assert.ok(await until(() => images() === drawn), `diagram ${drawn} appears once it is drawn`);
  }
  hidden.gate = null;
  assert.equal(pane.reloads, 0);
});

test("a diagram that never finishes does not hold back the one drawn before it", async () => {
  const draws = [];
  hidden.gate = (script) => (isDrawing(script) ? new Promise((release) => draws.push(release)) : undefined);
  await open("hang.md", "# Hang\n\n```mermaid\ngraph D\n```\n\n```mermaid\ngraph E\n```\n");
  assert.ok(await until(() => draws.length === 1));
  draws[0]();
  assert.ok(await until(() => images() === 1), "the first diagram appears while the second is being drawn");
  assert.equal(draws.length, 2);
  hidden.gate = null;
  draws[1]();
  assert.ok(await until(() => images() === 2));
});

test("a save that edits a diagram while the page waits for its colours never shows the diagram as code", async () => {
  const doc = (graph) => `# Title\n\nSome text.\n\n\`\`\`js\nfirst\n\`\`\`\n\n\`\`\`mermaid\n${graph}\n\`\`\`\n`;
  const lexes = [];
  hidden.gate = (script) => (isDrawing(script) ? undefined : new Promise((release) => lexes.push(release)));
  const target = await open("flicker.md", doc("graph F"));
  assert.equal(diagram(), "<svg>graph F</svg>");
  const draws = [];
  const seen = await seenDuring(diagram, async () => {
    hidden.gate = (script) => (isDrawing(script) ? new Promise((release) => draws.push(release)) : undefined);
    fs.writeFileSync(target, doc("graph G"));
    for (const release of lexes) release();
    await wait(2);
    app.poll(target);
    await wait(150);
    hidden.gate = null;
    for (const release of draws) release();
    assert.ok(await until(() => diagram() === "<svg>graph G</svg>"));
  });
  assert.deepEqual(seen, ["<svg>graph F</svg>", "<svg>graph G</svg>"]);
  assert.equal(pane.reloads, 0);
});

test("a save's update does not take the render of an image request, which stops waiting for the diagram", async () => {
  const doc = (version) =>
    `# Self\n\n![me](self.md)\n\n\`\`\`js\ncode ${version}\n\`\`\`\n\n\`\`\`mermaid\ngraph ${version}\n\`\`\`\n`;
  const target = await open("self.md", doc("H"));
  assert.equal(diagram(), "<svg>graph H</svg>");
  const held = [];
  const seen = await seenDuring(diagram, async () => {
    hidden.gate = () => new Promise((release) => held.push(release));
    fs.writeFileSync(target, doc("I"));
    app.poll(target);
    // The page's image asks for the document while the save is being settled.
    void app.request(target);
    await wait(300);
    hidden.gate = null;
    for (const release of held) release();
    assert.ok(await until(() => diagram() === "<svg>graph I</svg>"));
  });
  assert.deepEqual(seen, ["<svg>graph H</svg>", "<svg>graph I</svg>"]);
  assert.equal(pane.reloads, 0);
});

test("a save written in two parts while the page waits for its colours never shows the first part alone", async () => {
  const PARAGRAPHS = 200;
  const text = (save, code) =>
    `# Title\n\nSave ${save}.\n\n\`\`\`js\n${code}\n\`\`\`\n\n` +
    Array.from({ length: PARAGRAPHS }, (_, line) => `Line ${line} of the text.\n\n`).join("");
  const held = [];
  hidden.gate = () => new Promise((release) => held.push(release));
  const target = await open("parts.md", text(0, "before"));
  const paragraphs = () => page().querySelectorAll("main > p").length;
  const seen = await seenDuring(paragraphs, async () => {
    const content = text(1, "after");
    const descriptor = fs.openSync(target, "w");
    app.poll(target);
    await wait(5);
    fs.writeSync(descriptor, content.slice(0, 600));
    app.poll(target);
    held[0]();
    await wait(10);
    fs.writeSync(descriptor, content.slice(600));
    fs.closeSync(descriptor);
    app.poll(target);
    await wait(300);
    hidden.gate = null;
    for (const release of held) release();
    assert.ok(await until(() => app.text().includes("Save 1.")));
  });
  assert.deepEqual(seen, [PARAGRAPHS + 1]);
  assert.equal(pane.reloads, 0);
});
