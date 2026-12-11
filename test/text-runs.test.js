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
