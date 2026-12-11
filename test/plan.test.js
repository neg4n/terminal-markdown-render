const assert = require("node:assert/strict");
const { test } = require("node:test");

const { planUpdate } = require("../dist/plan.js");
const { random } = require("./page-edits");

const SHELL = "<main>\u0000blocks\u0000\u0000tail\u0000</main>";
const HTML = ["<p>a</p>\n", "<p>b</p>\n", "<h2>c</h2>\n", "<pre>d</pre>\n", ""];

function parts(blocks, { tail = "", outline = null, shell = SHELL, patchable = true } = {}) {
  let line = 1;
  const numbered = blocks.map((html) => ({ line: (line += 1 + (html.length % 3)), html }));
  return { shell, blocks: numbered, tail: { line: line + 1, html: tail }, outline, patchable };
}

// The page as a list of blocks with a tail and outline entries, changed as the page's patch function changes it.
function apply(page, patch) {
  assert.deepEqual(patch.before, [...page.blocks.map(({ line }) => line), page.tail.line]);
  assert.equal(patch.notes, page.tail.html !== "");
  assert.ok(patch.from >= 0 && patch.remove >= 0 && patch.from + patch.remove <= page.blocks.length);
  const inserted = patch.html
    .split(/<!--line:\d+-->/)
    .slice(1)
    .map((html) => ({ line: 0, html }));
  const blocks = [...page.blocks.slice(0, patch.from), ...inserted, ...page.blocks.slice(patch.from + patch.remove)];
  assert.equal(blocks.length + 1, patch.lines.length);
  return {
    blocks: blocks.map(({ html }, index) => ({ line: patch.lines[index], html })),
    tail: { line: patch.lines.at(-1), html: patch.tail ?? page.tail.html },
    outline: patch.outline ?? page.outline,
  };
}

// A random edit of a list of blocks: insert, delete, change, move or duplicate a block, at any place, ends included.
function edited(blocks, next) {
  const result = [...blocks];
  const at = () => Math.floor(next() * (result.length + 1));
  const html = () => HTML[Math.floor(next() * HTML.length)];
  const edits = 1 + Math.floor(next() * 3);
  for (let count = 0; count < edits; count++) {
    const kind = Math.floor(next() * 6);
    if (kind === 0) result.splice(at(), 0, html());
    else if (kind === 1 && result.length > 0) result.splice(Math.min(at(), result.length - 1), 1);
    else if (kind === 2 && result.length > 0) result[Math.min(at(), result.length - 1)] = html();
    else if (kind === 3 && result.length > 0) result.splice(at(), 0, ...result.splice(Math.min(at(), result.length - 1), 1));
    else if (kind === 4 && result.length > 0) {
      const index = Math.min(at(), result.length - 1);
      result.splice(index, 0, result[index]);
    }
  }
  return result;
}

test("a patch turns the page on screen into the new page, for random edits", () => {
  const next = random(7);
  for (let round = 0; round < 2000; round++) {
    const before = Array.from({ length: Math.floor(next() * 8) }, () => HTML[Math.floor(next() * HTML.length)]);
    const after = edited(before, next);
    const tails = ["", "<section data-footnotes>1</section>\n", "<section data-footnotes>2</section>\n"];
    const outlines = ["<li>a</li>", "<li>b</li>"];
    const shown = parts(before, { tail: tails[round % 3], outline: outlines[round % 2] });
    const fresh = parts(after, { tail: tails[(round >> 1) % 3], outline: outlines[(round >> 2) % 2] });
    const plan = planUpdate(shown, fresh);
    assert.equal(plan.kind, "patch");
    const page = apply({ blocks: shown.blocks, tail: shown.tail, outline: shown.outline }, plan.patch);
    assert.deepEqual(page, { blocks: fresh.blocks, tail: fresh.tail, outline: fresh.outline });
  }
});

test("a patch replaces only the blocks between the longest equal start and end", () => {
  const plan = planUpdate(parts(["a", "b", "c", "d"]), parts(["a", "x", "d"]));
  assert.equal(plan.kind, "patch");
  assert.equal(plan.patch.from, 1);
  assert.equal(plan.patch.remove, 2);
  assert.match(plan.patch.html, /^<!--line:\d+-->x$/);
});

test("an unchanged page gives a patch that changes nothing but the lines it sets again", () => {
  const shown = parts(["<p>a</p>\n", "<p>a</p>\n"], { tail: "<section data-footnotes></section>\n", outline: "<li></li>" });
  const plan = planUpdate(shown, shown);
  assert.equal(plan.kind, "patch");
  const { from, remove, html, lines, tail, outline } = plan.patch;
  assert.deepEqual({ from, remove, html, tail, outline }, { from: 2, remove: 0, html: "", tail: null, outline: null });
  assert.deepEqual(lines, [...shown.blocks.map(({ line }) => line), shown.tail.line]);
});

test("a page with another shell, an outline that comes or goes, or blocks that do not stand alone reloads", () => {
  const shown = parts(["a"], { outline: "<li>a</li>" });
  assert.deepEqual(planUpdate(shown, parts(["b"], { outline: "<li>a</li>", shell: `${SHELL}<svg></svg>` })), {
    kind: "reload",
  });
  assert.deepEqual(planUpdate(shown, parts(["a"], { outline: null })), { kind: "reload" });
  assert.deepEqual(planUpdate(parts(["a"]), parts(["a"], { outline: "<li>a</li>" })), { kind: "reload" });
  assert.deepEqual(planUpdate(shown, parts(["b"], { outline: "<li>a</li>", patchable: false })), { kind: "reload" });
  assert.deepEqual(planUpdate({ ...shown, patchable: false }, parts(["b"], { outline: "<li>a</li>" })), {
    kind: "reload",
  });
});
