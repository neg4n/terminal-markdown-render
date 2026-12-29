import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import type { Duplex } from "node:stream";
import { afterAll, beforeEach, expect, it } from "vitest";

import { connectTerminal } from "../../src/rex/terminal-link";
import type { TerminalLink } from "../../src/rex/terminal-link";
import type { BlockId, TerminalSize, ToRex } from "../../src/rex/wire";

// A Unix socket server in place of Rex, in a short directory, because the path must stay under about 100 bytes.
const directory = fs.mkdtempSync("/tmp/tmr-");
const endpoint = path.join(directory, "rex.sock");
const accepted: net.Socket[] = [];
// Rex does not close its side when the plugin ends its own.
const server = net.createServer({ allowHalfOpen: true }, (socket) => {
  socket.on("error", () => {});
  accepted.push(socket);
  server.emit("accepted");
});
server.listen(endpoint);
await once(server, "listening");
afterAll(() => {
  for (const socket of accepted) socket.destroy();
  server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

const TOKEN = Buffer.alloc(16, 7);
const HANDSHAKE_BYTES = 17;
const SIZE: TerminalSize = { columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 };

let sent: ToRex[];
let resizes: TerminalSize[];
let losses: number;
beforeEach(() => {
  sent = [];
  resizes = [];
  losses = 0;
});

function connect(to = endpoint): TerminalLink {
  return connectTerminal(
    { block: "block:1" as BlockId, stream: 4, token: TOKEN, size: SIZE, env: { TERM: "xterm-256color" } },
    { endpoint: to, send: (message) => sent.push(message), onResize: (size) => resizes.push(size), onLost: () => losses++ },
  );
}

async function connected(): Promise<{ link: TerminalLink; rex: net.Socket }> {
  const arrival = once(server, "accepted");
  const link = connect();
  await arrival;
  return { link, rex: accepted.at(-1)! };
}

async function readToEnd(socket: net.Socket): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function frame(kind: number, payload: Buffer | string): Buffer {
  const body = Buffer.from(payload as string);
  const head = Buffer.alloc(5);
  head[0] = kind;
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}

function resize(columns: number): Buffer {
  const body = Buffer.alloc(16);
  [columns, 24, 8, 16].forEach((value, index) => body.writeUInt32BE(value, index * 4));
  return frame(2, body);
}

// The two ends of an app's terminal: what the link gets, and what the app holds.
async function appTerminal(): Promise<{ stream: Duplex; app: net.Socket }> {
  const address = path.join(directory, "app.sock");
  const listener = net.createServer();
  listener.listen(address);
  await once(listener, "listening");
  const app = net.createConnection(address);
  const [stream] = (await once(listener, "connection")) as [net.Socket];
  listener.close();
  return { stream, app };
}

const closings = (): ToRex[] => sent.filter((message) => message.kind === "terminal-closed");

it("shakes hands, and counts exactly the bytes that Rex got after that", async () => {
  const { link, rex } = await connected();
  const { stream, app } = await appTerminal();
  const received = readToEnd(rex);
  link.attach(stream);
  link.say("hello ");
  const picture = Buffer.alloc(3_000_000, 0x61);
  app.end(picture);
  await once(stream, "close");
  link.finish({ kind: "done" });
  await link.closed;
  const bytes = await received;
  expect(bytes.subarray(0, HANDSHAKE_BYTES)).toEqual(Buffer.concat([Buffer.of(1), TOKEN]));
  expect(bytes.length - HANDSHAKE_BYTES).toBe("hello ".length + picture.length);
  expect(sent).toEqual([
    { kind: "terminal-closed", block: "block:1", stream: 4, delivered: bytes.length - HANDSHAKE_BYTES, ending: { kind: "done" } },
  ]);
  expect(losses).toBe(0);
});

it("reports a connection that Rex closed once, whatever comes after", async () => {
  const { link, rex } = await connected();
  link.say("four");
  await once(rex, "readable");
  rex.resume();
  rex.end();
  await link.closed;
  link.finish({ kind: "canceled" });
  link.finish({ kind: "stopped" });
  expect(closings()).toMatchObject([{ delivered: 4, ending: { kind: "lost" } }]);
  expect(losses).toBe(1);
});

it("keeps the first ending when Rex closes at the same time", async () => {
  const { link, rex } = await connected();
  rex.end();
  link.finish({ kind: "canceled" });
  link.finish({ kind: "done" });
  await link.closed;
  expect(closings()).toMatchObject([{ ending: { kind: "canceled" } }]);
  expect(losses).toBe(0);
});

it("reports a connection it could not make as lost, with nothing delivered", async () => {
  const link = connect(path.join(directory, "nobody.sock"));
  link.say("unheard");
  await link.closed;
  expect(closings()).toMatchObject([{ delivered: 0, ending: { kind: "lost" } }]);
  expect(losses).toBe(1);
});

it("stops reading the app while Rex does not read, and goes on after", async () => {
  const { link, rex } = await connected();
  const { stream, app } = await appTerminal();
  const paused = once(stream, "pause");
  link.attach(stream);
  const bytes = 8_000_000;
  app.end(Buffer.alloc(bytes, 0x62));
  await paused;
  expect(app.writableLength).toBeGreaterThan(0);
  const received = readToEnd(rex);
  await once(stream, "close");
  link.finish({ kind: "done" });
  expect((await received).length).toBe(HANDSHAKE_BYTES + bytes);
  await link.closed;
});

it("stops reading Rex while the app does not read, and goes on after", async () => {
  const { link, rex } = await connected();
  const { stream, app } = await appTerminal();
  link.attach(stream);
  const typed = Buffer.alloc(8_000_000, 0x63);
  rex.write(frame(1, typed));
  rex.write(resize(90));
  await expect.poll(() => rex.writableLength).toBeGreaterThan(0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(link.size.columns).toBe(80);
  let got = 0;
  app.on("data", (bytes: Buffer) => (got += bytes.length));
  await expect.poll(() => got, { timeout: 5000 }).toBe(typed.length);
  await expect.poll(() => link.size.columns).toBe(90);
  link.finish({ kind: "stopped" });
  rex.resume();
  await link.closed;
});

it("reads Rex again when the app that did not read is gone", async () => {
  const { link, rex } = await connected();
  const { stream } = await appTerminal();
  link.attach(stream);
  rex.write(frame(1, Buffer.alloc(8_000_000)));
  rex.write(resize(91));
  await expect.poll(() => rex.writableLength).toBeGreaterThan(0);
  // Until every buffer on the way is full, the link still reads.
  await new Promise((resolve) => setTimeout(resolve, 100));
  stream.destroy();
  await expect.poll(() => link.size.columns, { timeout: 5000 }).toBe(91);
  link.finish({ kind: "stopped" });
  rex.resume();
  await link.closed;
});

it("reads the app to its end when Rex went away without reading", async () => {
  const { link } = await connected();
  const { stream, app } = await appTerminal();
  const paused = once(stream, "pause");
  link.attach(stream);
  app.end(Buffer.alloc(8_000_000));
  await paused;
  link.finish({ kind: "canceled" });
  await Promise.all([link.closed, once(stream, "close")]);
  expect(closings()).toHaveLength(1);
});

it("keeps what was typed for an app that is on its way, up to 64 KiB, and drops what was typed for nobody", async () => {
  const { link, rex } = await connected();
  // The size that follows the typing shows that the link has read it.
  const typed = async (text: string, columns: number): Promise<void> => {
    rex.write(Buffer.concat([frame(1, text), resize(columns)]));
    await expect.poll(() => link.size.columns).toBe(columns);
  };
  await typed("nobody", 81);
  link.holdInput();
  await typed("first ", 82);
  await typed("x".repeat(70_000), 83);
  await typed("late", 84);
  const app = new PassThrough();
  const input = new PassThrough();
  link.attach(Object.assign(app, { write: (bytes: Uint8Array) => input.write(bytes) }));
  await typed("now", 85);
  link.dropInput();
  await typed("gone", 86);
  input.end();
  const given = Buffer.concat(await input.toArray()).toString();
  expect(given).toBe("first ".padEnd(64 * 1024, "x") + "now");
  expect(resizes.map(({ columns }) => columns)).toEqual([81, 82, 83, 84, 85, 86]);
  link.finish({ kind: "stopped" });
  rex.resume();
  await link.closed;
});
