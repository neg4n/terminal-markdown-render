import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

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

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function readLines(socket: net.Socket, onLine: (line: string) => void): void {
  let buffered = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    const lines = (buffered + chunk).split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) onLine(line);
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

function write(client: net.Socket, message: Shown | Position): void {
  if (client.writable) client.write(`${JSON.stringify(message)}\n`);
}
