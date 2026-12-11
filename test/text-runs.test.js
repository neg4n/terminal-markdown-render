const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Marked } = require("marked");

const { renderBody } = require("./renderer");

const plain = new Marked({ gfm: true });

// The text between a line break or `@` and the construct: nothing, or a word of `length - 1` letters and a space.
function gap(length) {
  return length === 0 ? "" : `${"a".repeat(length - 1)} `;
}

const before = {
  "a line break": "first line\n",
  "an @": "thanks @",
};

const blocks = {
  paragraph: (text) => text,
  "list item": (text) => `- ${text.replace(/\n/g, "\n  ")}`,
  blockquote: (text) => `> ${text.replace(/\n/g, "\n> ")}`,
};

function links(html) {
  return html.match(/<a [^>]*>[^<]*<\/a>/g) ?? [];
}

function* cases(construct) {
  for (const [where, prefix] of Object.entries(before)) {
    for (const [block, wrap] of Object.entries(blocks)) {
      for (let length = 0; length <= 12; length++) {
        yield { label: `${where}, ${length} after, in a ${block}`, source: `${wrap(prefix + gap(length) + construct)}\n` };
      }
    }
  }
}

for (const autolink of ["https://example.com/docs", "http://example.com/docs", "www.example.com", "bob@example.com"]) {
  test(`${autolink} after a line break or an @ links as marked links it`, async () => {
    for (const { label, source } of cases(autolink)) {
      assert.deepEqual(links(await renderBody(source)), links(plain.parse(source)), label);
    }
  });
}

test("an emoji shortcode after a line break or an @ becomes the emoji", async () => {
  for (const { label, source } of cases(":tada:")) {
    const body = await renderBody(source);
    assert.ok(body.includes("🎉") && !body.includes(":tada:"), `${label}: ${body}`);
  }
});

test("a formula after a line break or an @ renders", async () => {
  for (const { label, source } of cases("$x$")) {
    const body = await renderBody(source);
    assert.ok(body.includes('class="katex"') && !body.includes("$x$"), `${label}: ${body}`);
  }
});

test("an email after a line break links the whole address", async () => {
  const body = await renderBody("line1\nmail bob@example.com\n");
  assert.deepEqual(links(body), ['<a href="mailto:bob@example.com">bob@example.com</a>']);
});

// A small seeded generator, so a failure names a case that can be run again.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = ["`", "``", "`", "~", "~~", "(", ")", "a", "b", " ", "\n", "*", "_", "\\", "[", "]", "<", "!"];

// The page without what the renderer adds on purpose: line markers, heading ids and permalinks.
function shown(html) {
  return html
    .replace(/<!--line:\d+-->/g, "")
    .replace(/<a class="anchor" [^>]*>[\s\S]*?<\/a>/g, "")
    .replace(/<(h\d) id="[^"]*">/g, "<$1>");
}

test("text without emoji or math renders as marked renders it, in paragraphs and headings", async () => {
  let compared = 0;
  for (let seed = 1; seed <= 6000; seed++) {
    const next = random(seed);
    let text = "";
    for (let length = 1 + Math.floor(next() * 14); length > 0; length--) {
      text += PIECES[Math.floor(next() * PIECES.length)];
    }
    const source = seed % 2 === 0 ? `# x${text.replace(/\n/g, " ")}\n` : `x${text}\n`;
    // Lines that start a code fence or a list make more than one block; the comparison is about inline text.
    const blocks = plain.lexer(source).filter((token) => token.type !== "space");
    if (blocks.length !== 1 || !["paragraph", "heading"].includes(blocks[0].type)) continue;
    compared += 1;
    assert.equal(shown(await renderBody(source)), shown(plain.parse(source)), `seed ${seed}: ${JSON.stringify(source)}`);
  }
  assert.ok(compared > 5000, `only ${compared} cases were one paragraph or heading`);
});

test("a run of backticks stays one run, so it opens no code span inside it", async () => {
  assert.equal(await renderBody("``(`\n"), "<!--line:1--><p>``(`</p>\n<!--line:2-->");
});

test("a long run of backticks renders quickly", async () => {
  const started = performance.now();
  await renderBody(`a${"`".repeat(64_000)}\n`);
  // Plain marked takes a few milliseconds; cut into one run per character this took seven seconds.
  assert.ok(performance.now() - started < 1000, `${performance.now() - started} ms`);
});
