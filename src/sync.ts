import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { isAlive } from "./alive";
import { readLines } from "./json-lines";

// Scroll sync with editors. Each preview listens on <state dir>/terminal-markdown-render/<name>.sock, named after
// a pid that lives as long as the preview, and speaks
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
  name?: number;
  onConnect(reply: (message: Shown) => void): void;
  onPosition(position: Position): void;
}

const SOCKET = /^(\d+)\.sock$/;
const MAX_LINE_BYTES = 64 * 1024;
const MAX_CLIENTS = 64;
const MAX_QUEUED_BYTES = 1024 * 1024;

export function startSync({ name = process.pid, onConnect, onPosition }: SyncOptions): SyncServer {
  const dir = stateDirectory();
  const own = path.join(dir, `${name}.sock`);
  const clients = new Set<net.Socket>();
  const server = net.createServer((client) => {
    clients.add(client);
    client.on("error", () => client.destroy());
    client.on("close", () => clients.delete(client));
    readLines(client, MAX_LINE_BYTES, (line) => {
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
  removeStale(dir, name);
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
export function stateDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const state = env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(state, "terminal-markdown-render");
}

// Sockets of previews that were killed stay behind; their pid is gone. A leftover of this name goes too.
function removeStale(dir: string, own: number): void {
  for (const entry of entries(dir)) {
    const pid = SOCKET.exec(entry)?.[1];
    if (!pid || (Number(pid) !== own && isAlive(Number(pid)))) continue;
    try {
      fs.unlinkSync(path.join(dir, entry));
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

function write(client: net.Socket, message: Shown | Position): void {
  if (!client.writable) return;
  client.write(`${JSON.stringify(message)}\n`);
  if (client.writableLength > MAX_QUEUED_BYTES) client.destroy();
}
