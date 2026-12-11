const assert = require("node:assert/strict");
const { test } = require("node:test");

const { renderBody } = require("./renderer");

// Renders `code` in a js fence with a highlighter that returns `spans`, and returns the HTML inside <code>.
async function paintWith(code, spans) {
  const body = await renderBody("```js\n" + code + "\n```\n", async () => [spans]);
  const inner = /<code class="language-js">([\s\S]*)<\/code>/.exec(body);
  if (!inner) throw new Error(`no highlighted code block in ${body}`);
  return inner[1];
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"' };

function decode(html) {
  return html.replace(/&(?:#(\d+)|(\w+));/g, (entity, code, name) =>
    code ? String.fromCharCode(Number(code)) : (ENTITIES[name] ?? entity),
  );
}

function textOf(html) {
  return decode(html.replace(/<[^>]*>/g, ""));
}

const S = (type, start, end) => ({ type, start, end });

test("valid spans keep today's output", async () => {
  const code = "let a = 1;";
  assert.equal(
    await paintWith(code, [S("keyword", 0, 3), S("number", 8, 9)]),
    '<span class="t-keyword">let</span> a = <span class="t-number">1</span>;\n',
  );
  assert.equal(
    await paintWith(code, [S("keyword", 0, 6), S("number", 4, 9)]),
    '<span class="t-keyword">let a </span><span class="t-number">= 1</span>;\n',
  );
  assert.equal(
    await paintWith(code, [S("number", 8, 9), S("keyword", 0, 3)]),
    'let a = <span class="t-number">1</span>;\n',
  );
  assert.equal(await paintWith(code, [S("plain", 0, 3)]), "let a = 1;\n");
});

test("hostile spans neither repeat nor lose code text", async () => {
  const code = "let a = 1;\nconst b = 2;";
  const cases = {
    "zero width": [S("keyword", 3, 3), S("keyword", 4, 4)],
    reversed: [S("keyword", 6, 2)],
    "NaN start": [S("keyword", NaN, 3)],
    "NaN end": [S("keyword", 2, NaN)],
    "Infinity end": [S("keyword", 2, Infinity)],
    "Infinity start": [S("keyword", Infinity, Infinity)],
    "-Infinity start": [S("keyword", -Infinity, 5)],
    fractional: [S("keyword", 0.5, 3.5)],
    "past the end": [S("keyword", 3, 9999)],
  };
  for (const [name, spans] of Object.entries(cases)) {
    assert.equal(await paintWith(code, spans), "let a = 1;\nconst b = 2;\n", name);
  }
});

test("a span type that is not a plain word is not written into the page", async () => {
  const html = await paintWith("let a = 1;", [S('x"><canary-a onerror=1>', 0, 3), S("Keyword", 4, 5)]);
  assert.equal(html, "let a = 1;\n");
});

test("a span boundary inside a surrogate pair moves to the start of the pair", async () => {
  const html = await paintWith("a😀b", [S("keyword", 0, 2), S("number", 2, 4)]);
  assert.equal(html, '<span class="t-keyword">a</span><span class="t-number">😀b</span>\n');
});

// mulberry32, so every run checks the same span lists.
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomSpans(next, length) {
  const bound = () => {
    const roll = next();
    if (roll < 0.05) return [NaN, Infinity, -Infinity, 0.5][Math.floor(next() * 4)];
    return Math.floor(next() * (length + 6)) - 3;
  };
  const types = ["keyword", "string", "plain", "number", 'x"y', ""];
  return Array.from({ length: Math.floor(next() * 8) }, () =>
    S(types[Math.floor(next() * types.length)], bound(), bound()),
  );
}

test("painted code always reads back as the code, with whole characters in each piece", async () => {
  const codes = ['let s = "a & <b>";', "a😀b😀😀c", "x &amp; y &lt;b&gt; &#65; 'q'", "\t\n\n😀"];
  const next = random(20261211);
  for (let round = 0; round < 300; round += 1) {
    const code = codes[round % codes.length];
    const spans = randomSpans(next, code.length);
    const html = await paintWith(code, spans);
    const context = `${code} ${spans.map(({ type, start, end }) => `${type}:${start}-${end}`).join(" ")}`;
    assert.equal(textOf(html), code + "\n", context);
    for (const piece of html.split(/<[^>]*>/)) assert.ok(decode(piece).isWellFormed(), context);
    for (const [, type] of html.matchAll(/<span class="([^"]*)">/g)) assert.match(type, /^t-[a-z]+$/, context);
  }
});
