import * as fc from "fast-check";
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

// decodeSource as it was written over Buffer, before it moved to Uint8Array and TextDecoder to run in WebKit as well.
function bufferDecode(bytes: Buffer): string {
  const startsWith = (mark: readonly number[]): boolean => mark.every((byte, index) => bytes[index] === byte);
  if (startsWith([0xef, 0xbb, 0xbf])) return bytes.toString("utf8", 3);
  if (startsWith([0xff, 0xfe])) return bytes.toString("utf16le", 2).toWellFormed();
  if (startsWith([0xfe, 0xff])) {
    const pairs = bytes.subarray(2);
    return Buffer.from(pairs.subarray(0, pairs.length - (pairs.length % 2))).swap16().toString("utf16le").toWellFormed();
  }
  return bytes.toString("utf8");
}

it("decodes any bytes as the Buffer decoding did", () => {
  const marks = fc.constantFrom([], [0xef, 0xbb, 0xbf], [0xff, 0xfe], [0xfe, 0xff], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]);
  const body = fc.oneof(
    fc.uint8Array({ maxLength: 64 }),
    fc.string({ unit: "grapheme", maxLength: 16 }).map((text) => new Uint8Array(Buffer.from(text, "utf16le"))),
  );
  fc.assert(
    fc.property(marks, body, (mark, rest) => {
      const bytes = Buffer.concat([Buffer.from(mark), rest]);
      expect(decodeSource(new Uint8Array(bytes))).toBe(bufferDecode(bytes));
    }),
    { numRuns: 5000 },
  );
});
