// The text of a Markdown file. A UTF-8 byte-order mark is dropped, so a `#` right after it still starts a heading.
// A file is read as UTF-16 only when it starts with a UTF-16 byte-order mark; anything else is UTF-8.
export function decodeSource(bytes: Buffer): string {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return bytes.toString("utf8", 3);
  if (startsWith(bytes, [0xff, 0xfe])) return bytes.toString("utf16le", 2);
  if (startsWith(bytes, [0xfe, 0xff])) return swapPairs(bytes.subarray(2)).toString("utf16le");
  return bytes.toString("utf8");
}

function startsWith(bytes: Buffer, mark: readonly number[]): boolean {
  return mark.every((byte, index) => bytes[index] === byte);
}

// Big-endian UTF-16 as little-endian. A trailing odd byte is dropped, as the little-endian decoder drops it too.
function swapPairs(bytes: Buffer): Buffer {
  return Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2))).swap16();
}
