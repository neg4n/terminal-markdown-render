import type net from "node:net";

const NEWLINE = 0x0a;

// Lines are cut as bytes, so a character split between two reads decodes whole. A peer that sends a line longer
// than maxBytes is cut off.
export function readLines(socket: net.Socket, maxBytes: number, onLine: (line: string) => void): void {
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  socket.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, start)) {
      if (pendingBytes + end - start > maxBytes) break;
      pending.push(chunk.subarray(start, end));
      onLine(Buffer.concat(pending).toString("utf8"));
      pending = [];
      pendingBytes = 0;
      start = end + 1;
    }
    pending.push(chunk.subarray(start));
    pendingBytes += chunk.length - start;
    if (pendingBytes > maxBytes) socket.destroy();
  });
}
