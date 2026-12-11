const assert = require("node:assert/strict");
const { test } = require("node:test");

const { escapeHtml } = require("../dist/html.js");

// The implementation before the one-pass rewrite, kept as the reference the output must match byte for byte.
function referenceEscapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// mulberry32, so every run checks the same strings.
function random(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The five special characters, astral characters, both halves of a surrogate pair on their own, and ordinary text.
const PIECES = ["&", "<", ">", '"', "'", "😀", "𝔸", "\uD83D", "\uDE00", "a", "Z", " ", "\n", "&amp;", "é", "#", ";"];

test("escapeHtml writes the same as the reference on seeded random strings", () => {
  const next = random(20261211);
  for (let round = 0; round < 5000; round += 1) {
    const length = Math.floor(next() * 24);
    const text = Array.from({ length }, () => PIECES[Math.floor(next() * PIECES.length)]).join("");
    assert.equal(escapeHtml(text), referenceEscapeHtml(text), JSON.stringify(text));
  }
});

test("escapeHtml writes each special character as a numeric reference and leaves other text as it is", () => {
  assert.equal(escapeHtml(`a&b<c>d"e'f`), "a&#38;b&#60;c&#62;d&#34;e&#39;f");
  assert.equal(escapeHtml("plain 😀 text"), "plain 😀 text");
  assert.equal(escapeHtml(""), "");
  assert.equal(escapeHtml("<"), "&#60;");
});
