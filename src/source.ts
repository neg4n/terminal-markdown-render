export function decodeSource(bytes: Buffer): string {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return bytes.toString("utf8", 3);
  if (startsWith(bytes, [0xff, 0xfe])) return wellFormed(bytes.toString("utf16le", 2));
  if (startsWith(bytes, [0xfe, 0xff])) return wellFormed(swapPairs(bytes.subarray(2)).toString("utf16le"));
  return bytes.toString("utf8");
}

function wellFormed(text: string): string {
  return text.replace(/\p{Cs}/gu, "\ufffd");
}

function startsWith(bytes: Buffer, mark: readonly number[]): boolean {
  return mark.every((byte, index) => bytes[index] === byte);
}

function swapPairs(bytes: Buffer): Buffer {
  return Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2))).swap16();
}
