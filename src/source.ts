// Uint8Array and TextDecoder, not Buffer, so the same code runs in Node and in the engine's WebKit view. The decoders
// keep a byte-order mark they meet (ignoreBOM), as Buffer's toString does; the mark that names the encoding is cut
// off before.
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });
const UTF16LE = new TextDecoder("utf-16le", { ignoreBOM: true });

export function decodeSource(bytes: Uint8Array): string {
  if (startsWith(bytes, [0xef, 0xbb, 0xbf])) return UTF8.decode(bytes.subarray(3));
  if (startsWith(bytes, [0xff, 0xfe])) return UTF16LE.decode(evenLength(bytes.subarray(2))).toWellFormed();
  if (startsWith(bytes, [0xfe, 0xff])) return UTF16LE.decode(swapPairs(bytes.subarray(2))).toWellFormed();
  return UTF8.decode(bytes);
}

function startsWith(bytes: Uint8Array, mark: readonly number[]): boolean {
  return mark.every((byte, index) => bytes[index] === byte);
}

// A last odd byte is dropped, as Buffer's utf16le decoding drops it.
function evenLength(bytes: Uint8Array): Uint8Array {
  return bytes.subarray(0, bytes.length - (bytes.length % 2));
}

function swapPairs(bytes: Uint8Array): Uint8Array {
  const even = evenLength(bytes);
  const swapped = new Uint8Array(even.length);
  for (let index = 0; index < even.length; index += 2) {
    swapped[index] = even[index + 1] ?? 0;
    swapped[index + 1] = even[index] ?? 0;
  }
  return swapped;
}
