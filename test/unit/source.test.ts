import { expect, it } from "vitest";

import { decodeSource } from "../../src/source";

const TEXT = "# Zażółć 😀\n";

it.each([
  ["UTF-8", Buffer.from(TEXT, "utf8")],
  ["UTF-8 with a byte-order mark", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(TEXT, "utf8")])],
  ["UTF-16 little-endian", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(TEXT, "utf16le")])],
  ["UTF-16 big-endian", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(TEXT, "utf16le").swap16()])],
])("decodes %s", (_name, bytes) => {
  expect(decodeSource(bytes)).toBe(TEXT);
});

it("reads an unpaired surrogate in UTF-16 as U+FFFD", () => {
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from([0x3d, 0xd8, 0x61, 0x00])]);
  expect(decodeSource(bytes)).toBe("\ufffda");
});
