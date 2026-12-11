const assert = require("node:assert/strict");
const { test } = require("node:test");

const { applyPatch } = require("../dist/page-script.js");
const { decodeSource } = require("../dist/source.js");

const TEXT = "# Título 🎉\nsecond line\n";

test("UTF-8 without a byte-order mark reads as it is", () => {
  assert.equal(decodeSource(Buffer.from(TEXT, "utf8")), TEXT);
});

test("a UTF-8 byte-order mark is dropped", () => {
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(TEXT, "utf8")]);
  assert.equal(decodeSource(bytes), TEXT);
});

test("UTF-16 little-endian with a byte-order mark is decoded", () => {
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(TEXT, "utf16le")]);
  assert.equal(decodeSource(bytes), TEXT);
});

test("UTF-16 big-endian with a byte-order mark is decoded", () => {
  const bytes = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(TEXT, "utf16le").swap16()]);
  assert.equal(decodeSource(bytes), TEXT);
});

test("an empty file is empty text", () => {
  assert.equal(decodeSource(Buffer.alloc(0)), "");
});

test("an unpaired surrogate in UTF-16 reads as U+FFFD, so a page load and a patch carry the same text", async () => {
  const lone = Buffer.from([0x00, 0xd8]);
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("a", "utf16le"), lone, Buffer.from("b 🎉\n", "utf16le")]);
  const text = decodeSource(bytes);
  assert.equal(text, "a�b 🎉\n");
  const html = `<p>${text}</p>`;
  // A load sends the page as UTF-8; a patch carries it in a script as JSON.
  const loaded = await new Response(html).text();
  const script = applyPatch({ before: [], notes: false, from: 0, remove: 0, html, lines: [], tail: null, outline: null }, 1, 2);
  const patched = JSON.parse(script.slice(script.indexOf(".patch(") + ".patch(".length, -1)).html;
  assert.equal(patched, loaded);
});
