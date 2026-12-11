import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { isAlive } from "./alive";

// Scroll sync with editors. Each preview listens on <state dir>/terminal-markdown-render/<pid>.sock and speaks
// JSON lines: {"file"} says which file the preview shows, {"file", "line"} says which source line is at the top
// of a view of that file. Sync is optional, so no failure here reaches the app.

export interface Shown {
  file: string;
}

export interface Position {
  file: string;
  line: number;
}

export interface SyncServer {
  hasClients(): boolean;
  send(message: Shown | Position): void;
  close(): void;
}

interface SyncOptions {
  onConnect(reply: (message: Shown) => void): void;
  onPosition(position: Position): void;
}

const SOCKET = /^(\d+)\.sock$/;
// Real messages are a path and a line number, a few KB at most.
const MAX_LINE_BYTES = 64 * 1024;
const MAX_CLIENTS = 64;
const MAX_QUEUED_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

export function startSync({ onConnect, onPosition }: SyncOptions): SyncServer {
  const dir = socketDir();
  const own = path.join(dir, `${process.pid}.sock`);
  const clients = new Set<net.Socket>();
  const server = net.createServer((client) => {
    clients.add(client);
    client.on("error", () => client.destroy());
    client.on("close", () => clients.delete(client));
    readLines(client, (line) => {
      const position = parsePosition(line);
      if (position) onPosition(position);
    });
    onConnect((message) => write(client, message));
  });
  server.maxConnections = MAX_CLIENTS;
  server.on("error", () => {});
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch {}
  removeStale(dir);
  try {
    server.listen(own);
  } catch {}
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    process.off("exit", close);
    for (const client of clients) client.destroy();
    server.close();
    try {
      fs.unlinkSync(own);
    } catch {}
  };
  process.on("exit", close);
  return {
    hasClients: () => clients.size > 0,
    send(message) {
      for (const client of clients) write(client, message);
    },
    close,
  };
}

// Editors compute the same directory, so it comes from the environment alone, not from os.tmpdir().
function socketDir(): string {
  const state = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(state, "terminal-markdown-render");
}

// Sockets of previews that were killed stay behind; their pid is gone. This pid's own leftover goes too.
function removeStale(dir: string): void {
  for (const name of entries(dir)) {
    const pid = SOCKET.exec(name)?.[1];
    if (!pid || (Number(pid) !== process.pid && isAlive(Number(pid)))) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {}
  }
}

function entries(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

// A line longer than MAX_LINE_BYTES drops the client. Each chunk is searched for newlines once and the
// unfinished line is kept as a list of chunks, so a long line costs time and memory in proportion to its length.
function readLines(socket: net.Socket, onLine: (line: string) => void): void {
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  socket.on("data", (chunk: Buffer) => {
    let start = 0;
    for (let end = chunk.indexOf(NEWLINE); end >= 0; end = chunk.indexOf(NEWLINE, start)) {
      if (pendingBytes + end - start > MAX_LINE_BYTES) break;
      pending.push(chunk.subarray(start, end));
      onLine(Buffer.concat(pending).toString("utf8"));
      pending = [];
      pendingBytes = 0;
      start = end + 1;
    }
    pending.push(chunk.subarray(start));
    pendingBytes += chunk.length - start;
    if (pendingBytes > MAX_LINE_BYTES) socket.destroy();
  });
}

function parsePosition(line: string): Position | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || !("file" in value) || !("line" in value)) return null;
  const { file, line: top } = value;
  if (typeof file !== "string" || typeof top !== "number" || !Number.isInteger(top) || top < 1) return null;
  return { file, line: top };
}

// A client that does not read would make the preview keep every message for it, so it is dropped once more than
// MAX_QUEUED_BYTES wait.
function write(client: net.Socket, message: Shown | Position): void {
  if (!client.writable) return;
  client.write(`${JSON.stringify(message)}\n`);
  if (client.writableLength > MAX_QUEUED_BYTES) client.destroy();
}
