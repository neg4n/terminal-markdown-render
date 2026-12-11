const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { hidden, pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const file = path.join(userData, "README.md");
// A code block besides the diagram, so the page has the same shell whether the diagram shows as code or as an image.
const doc = (diagram, code = "first") =>
  `# Title\n\nSome text.\n\n\`\`\`js\n${code}\n\`\`\`\n\n\`\`\`mermaid\n${diagram}\n\`\`\`\n`;
fs.writeFileSync(file, doc("graph A"));
const app = startApp(file);

const isDrawing = (script) => script.includes("mermaid.render(");
// Holds every drawing until the test answers it; other calls of the hidden windows go on.
function holdDrawings() {
  const releases = [];
  hidden.gate = (script) => (isDrawing(script) ? new Promise((release) => releases.push(release)) : undefined);
  return releases;
}
const drawings = () => hidden.scripts.filter(isDrawing).length;

const page = () => app.dom.window.document;
// The source of the page's diagram while it shows as a code block, or null.
const diagramCode = () => page().querySelector("main code.language-mermaid")?.textContent ?? null;
// The SVG the page's diagram image shows, or null.
function diagramImage() {
  const src = page().querySelector("main div.mermaid img")?.getAttribute("src");
  return src ? Buffer.from(src.replace(/^data:image\/svg\+xml;base64,/, ""), "base64").toString("utf8") : null;
}
const code = () => page().querySelector("main code.language-js").innerHTML;
const patchScripts = () => pane.scripts.filter((script) => script.includes(".patch({"));

test("a slow drawer gives a first page with the diagram's source as code, then one patch that puts the image in", async () => {
  const releases = holdDrawings();
  const before = app.counts();
  await app.show();
  assert.equal(diagramCode(), "graph A\n");
  assert.equal(diagramImage(), null);
  assert.equal(releases.length, 1, "the drawing is still asked for");
  await wait(50);
  assert.deepEqual(app.counts(), before);
  hidden.gate = null;
  releases[0]();
  assert.ok(await until(() => diagramImage() !== null), "the diagram is drawn into the page");
  await wait(50);
  assert.equal(diagramImage(), "<svg>graph A</svg>");
  assert.equal(diagramCode(), null);
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
});

test("a save that edits a diagram waits for the drawing and never shows the code block in between", async () => {
  const releases = holdDrawings();
  const before = app.counts();
  const sent = patchScripts().length;
  fs.writeFileSync(file, doc("graph B"));
  app.poll();
  assert.ok(await until(() => releases.length === 1), "the edited diagram is being drawn");
  await wait(100);
  assert.deepEqual(app.counts(), before, "nothing changes on screen while it is drawn");
  assert.equal(diagramImage(), "<svg>graph A</svg>");
  hidden.gate = null;
  releases[0]();
  assert.ok(await until(() => diagramImage() === "<svg>graph B</svg>"), "the new drawing replaces the old");
  await wait(50);
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
  for (const script of patchScripts().slice(sent)) assert.doesNotMatch(script, /language-mermaid/);
});

test("a drawing that fails leads to no follow-up", async () => {
  const draw = hidden.draw;
  hidden.draw = async () => null;
  try {
    fs.writeFileSync(file, doc("graph C"));
    const releases = holdDrawings();
    const before = app.counts();
    await app.show();
    assert.equal(diagramCode(), "graph C\n");
    hidden.gate = null;
    for (const release of releases) release();
    await wait(100);
    assert.deepEqual(app.counts(), before);
    assert.equal(diagramCode(), "graph C\n");
  } finally {
    hidden.draw = draw;
  }
});

test("a document whose code and diagram are both slow ends with both applied in one patch", async () => {
  fs.writeFileSync(file, doc("graph D", "second"));
  const releases = [];
  hidden.gate = () => new Promise((release) => releases.push(release));
  const before = app.counts();
  const drawn = drawings();
  await app.show();
  assert.equal(code(), "second\n");
  assert.equal(diagramCode(), "graph D\n");
  assert.equal(releases.length, 2, "the highlighting and the drawing are both asked for");
  hidden.gate = null;
  for (const release of releases) release();
  assert.ok(await until(() => diagramImage() !== null && code().includes("t-keyword")), "both are applied");
  await wait(100);
  assert.equal(code(), '<span class="t-keyword">s</span>econd\n');
  assert.equal(diagramImage(), "<svg>graph D</svg>");
  assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
  assert.equal(drawings(), drawn + 1, "the diagram is drawn once");
});

test("a page a save reloads waits for the edited diagram rather than show it as code", async () => {
  // A page without the page script cannot be patched: a save reloads it before rendering anything.
  app.answer = (script) => (script.length > 1000 ? null : undefined);
  await app.show();
  app.answer = null;
  const releases = holdDrawings();
  const { reloads } = app.counts();
  fs.writeFileSync(file, doc("graph E", "second"));
  app.poll();
  assert.ok(await until(() => pane.reloads === reloads + 1), "the save reloads");
  let answered = null;
  const answer = app.request().then((response) => (answered = response));
  assert.ok(await until(() => releases.length === 1), "the edited diagram is being drawn");
  await wait(100);
  assert.equal(answered, null, "the page waits for the drawing");
  hidden.gate = null;
  releases[0]();
  const { html } = await answer;
  assert.doesNotMatch(html, /language-mermaid/);
  assert.ok(html.includes(Buffer.from("<svg>graph E</svg>").toString("base64")));
});
