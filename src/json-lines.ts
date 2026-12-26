const NEWLINE = 0x0a;
const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });

// What readLines needs of a socket: Node's net.Socket, or the engine's socket over the runtime.
export interface LineSource {
  on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
  destroy(): unknown;
}

// Lines are cut as bytes, so a character split between two reads decodes whole. A peer that sends a line longer
// than maxBytes is cut off.
export function readLines(socket: LineSource, maxBytes: number, onLine: (line: string) => void): void {
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  socket.on("data", (chunk) => {
    let start = 0;
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, start)) {
      if (pendingBytes + end - start > maxBytes) break;
      pending.push(chunk.subarray(start, end));
      onLine(UTF8.decode(concat(pending)));
      pending = [];
      pendingBytes = 0;
      start = end + 1;
    }
    pending.push(chunk.subarray(start));
    pendingBytes += chunk.length - start;
    if (pendingBytes > maxBytes) socket.destroy();
  });
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  if (parts.length === 1 && parts[0] !== undefined) return parts[0];
  const whole = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}
