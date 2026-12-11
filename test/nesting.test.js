const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Marked } = require("marked");

const { createRenderer } = require("../dist/render.js");
const { NestingTooDeep, nestingLimit } = require("../dist/nesting.js");
const { colors, fakeHighlighter } = require("./renderer");

// Line i carries i quote markers, so the last line is `depth` quotes deep.
function growingQuote(depth) {
  return Array.from({ length: depth }, (_, i) => `${">".repeat(i + 1)} a`).join("\n") + "\n";
}

// Each item indented two more spaces than the one before, so the last is `depth` lists deep.
function listChain(depth) {
  return Array.from({ length: depth }, (_, i) => `${" ".repeat(2 * i)}- a`).join("\n") + "\n";
}

function fenceInListChain(depth) {
  const indent = " ".repeat(2 * depth);
  return `${listChain(depth)}${indent}\`\`\`\n${indent}code\n${indent}\`\`\`\n`;
}

// A quote holding a list holding a quote, and so on, `depth` containers in all.
function mixed(depth) {
  const markers = Array.from({ length: depth }, (_, i) => (i % 2 === 0 ? "> " : "- ")).join("");
  return `${markers}a\n`;
}

// A footnote definition holding a definition, and so on, `depth` definitions in all.
function nestedNotes(depth) {
  return `${"[^a]: ".repeat(depth)}x\n\ny[^a]\n`;
}

// One quote whose lines each start a list and continue it lazily.
function lazyList(lines) {
  return Array.from({ length: lines }, (_, i) => `> - a${i}\nb${i}`).join("\n") + "\n";
}

// A quote `depth` deep around `length` characters: it holds about depth × length characters across its levels.
function wideQuote(depth, length) {
  return `${">".repeat(depth)} ${"a".repeat(length)}\n`;
}

function count(html, tag) {
  return html.split(`<${tag}>`).length - 1;
}

function renderer() {
  return createRenderer({ highlight: fakeHighlighter().highlight });
}

// A lexer with the nesting limit alone, holding `budget` characters across levels.
function lexerWith(budget, ...extensions) {
  const markdown = new Marked(nestingLimit(budget).extension, ...extensions);
  return (source) => markdown.lexer(source);
}

test("a document nested 100 levels deep renders", async () => {
  const render = renderer();
  assert.equal(count(await render(growingQuote(100), "t", colors), "blockquote"), 100);
  assert.equal(count(await render(listChain(100), "t", colors), "ul"), 100);
  assert.match(await render(fenceInListChain(100), "t", colors), /<pre><code>code\n<\/code><\/pre>/);
  const page = await render(mixed(100), "t", colors);
  assert.equal(count(page, "blockquote") + count(page, "ul"), 100);
  assert.match(await render(nestedNotes(100), "t", colors), /<li id="fn-a">/);
});

test("a document nested 101 levels deep is refused", async () => {
  const render = renderer();
  for (const source of [growingQuote(101), listChain(101), fenceInListChain(101), mixed(101), nestedNotes(101)]) {
    await assert.rejects(render(source, "t", colors), NestingTooDeep);
  }
});

test("lists with every kind of marker, indented up to three spaces, count as levels", async () => {
  const render = renderer();
  for (const marker of ["*", "+", "1.", "123)", "   -", "   >"]) {
    const source = `${`${marker} `.repeat(101)}a\n`;
    await assert.rejects(render(source, "t", colors), NestingTooDeep, marker);
  }
});

// Without the limit a quote like this 1,375 lines long ends the process out of memory, and footnote definitions
// nested 20,000 deep overflow the stack.
test("much deeper nesting is refused quickly", async () => {
  const render = renderer();
  for (const source of [growingQuote(1500), listChain(400), fenceInListChain(400), mixed(5000), nestedNotes(200_000)]) {
    const started = performance.now();
    await assert.rejects(render(source, "t", colors), NestingTooDeep);
    assert.ok(performance.now() - started < 2000, `refused after ${performance.now() - started} ms`);
  }
});

test("quotes holding more characters across their levels than the budget are refused", () => {
  const lex = lexerWith(1_000_000);
  // Each quote holds about 100,000 characters across its 10 levels.
  assert.equal(lex(Array(9).fill(wideQuote(10, 10_000)).join("\n")).length, 17);
  assert.throws(() => lex(Array(11).fill(wideQuote(10, 10_000)).join("\n")), NestingTooDeep);
});

// marked's blockquote tokenizer hands each lazy line, with the rest of the quote, to the list tokenizer itself: a
// quote of 16,000 such lines ran the process out of memory.
test("the rest of a quote handed on at each lazy line counts against the budget", () => {
  const lex = lexerWith(1_000_000);
  // About 2,300 and 8,900 characters, two levels deep.
  lex(lazyList(150));
  assert.throws(() => lex(lazyList(600)), NestingTooDeep);
});

test("a 200 kB quoted document with lists and lazy lines renders", async () => {
  const render = renderer();
  const quotes = Array.from({ length: 3000 }, (_, i) => `> Quote ${i}\n> - one\n> - two\nlazy ${i}\n> more\n\nText\n`);
  const page = await render(quotes.join("\n"), "t", colors);
  assert.equal(count(page, "blockquote"), 3000);
  const lines = Array.from({ length: 8000 }, (_, i) => `> line ${i} of one long quote`).join("\n");
  const long = await render(`> - a\nlazy\n${lines}\n> - b\nlazy\n`, "t", colors);
  assert.equal(count(long, "blockquote"), 1);
});

// Lexes `inner` with the same extension while `outer`, at its line SWITCH, is being lexed. marked's tokenizer is
// shared by the lexers of one Marked and points at the lexer last started, so it is pointed back at the outer one.
function lexInterleaved(budget, outer, inner) {
  let innerTokens;
  const lex = lexerWith(budget, {
    extensions: [
      {
        name: "switch",
        level: "block",
        tokenizer(src) {
          const line = /^SWITCH(?:\n|$)/.exec(src);
          if (!line) return undefined;
          const outerLexer = this.lexer;
          innerTokens = lex(inner);
          outerLexer.tokenizer.lexer = outerLexer;
          return { type: "switch", raw: line[0] };
        },
      },
    ],
  });
  return { outer: lex(outer), inner: innerTokens };
}

test("documents lexed at the same time keep their own depth and characters", () => {
  // At the switch, the outer document has about 600,000 characters counted and is 60 levels deep; the inner one
  // counts as many and goes as deep.
  const deep = `${">".repeat(60)} SWITCH\n`;
  const { outer, inner } = lexInterleaved(1_000_000, `${wideQuote(60, 10_000)}\n${deep}`, wideQuote(60, 10_000));
  assert.equal(outer.length, 3);
  assert.equal(inner.length, 1);
});
