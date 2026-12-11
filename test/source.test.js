const assert = require("node:assert/strict");
const { test } = require("node:test");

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
