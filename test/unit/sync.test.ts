import { afterAll, test } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { startSync } from "../../src/sync";

// Cleanups registered by tests and helpers, run once the file's tests are done.
const later: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of later.reverse()) await cleanup();
});

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;

const SOCKET = path.join(state, "terminal-markdown-render", `${process.pid}.sock`);
const positions = [];
const sync = startSync({
  onConnect: (reply) => reply({ file: "/doc.md" }),
  onPosition: (position) => positions.push(position),
});

later.push(() => {
  sync.close();
  fs.rmSync(state, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, what) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function connect() {
  await until(() => fs.existsSync(SOCKET), "the socket");
  const socket = net.createConnection(SOCKET);
  socket.on("error", () => {});
  let received = "";
  socket.on("data", (data) => (received += data));
  await until(() => received.includes("\n"), "the {file} greeting");
  assert.deepEqual(JSON.parse(received.trim()), { file: "/doc.md" });
  return socket;
}

async function positionArrives(file, line) {
  await until(() => positions.some((p) => p.file === file && p.line === line), `${file}:${line}`);
}

test("a message split across chunks still parses, even inside a character", async () => {
  const client = await connect();
  const message = Buffer.from(`${JSON.stringify({ file: "/café.md", line: 7 })}\n`);
  const cut = message.indexOf(0xc3) + 1;
  client.write(message.subarray(0, cut));
  await sleep(30);
  client.write(message.subarray(cut));
  await positionArrives("/café.md", 7);
  client.destroy();
});

test("a 1 MB line without a newline closes that client and others keep working", async () => {
  const flood = await connect();
  const closed = new Promise((resolve) => flood.once("close", resolve));
  flood.write("x".repeat(1024 * 1024));
  await closed;

  const client = await connect();
  client.write(`${JSON.stringify({ file: "/doc.md", line: 3 })}\n`);
  await positionArrives("/doc.md", 3);
  client.destroy();
});

test("a client that never reads is dropped once 1 MiB waits for it, and others keep working", async () => {
  await until(() => !sync.hasClients(), "earlier clients to go");
  const stuck = await connect();
  stuck.pause();
  const file = `/${"x".repeat(4096)}.md`;
  for (let line = 1; line <= 1000; line++) sync.send({ file, line });
  await until(() => !sync.hasClients(), "the client that does not read to be dropped");
  stuck.destroy();

  const client = await connect();
  client.write(`${JSON.stringify({ file: "/doc.md", line: 5 })}\n`);
  await positionArrives("/doc.md", 5);
  client.destroy();
});

test("at most 64 clients at once", async () => {
  await until(() => !sync.hasClients(), "earlier clients to go");
  const clients = [];
  for (let i = 0; i < 64; i++) clients.push(await connect());

  const extra = net.createConnection(SOCKET);
  extra.on("error", () => {});
  let greeted = false;
  extra.on("data", () => (greeted = true));
  await new Promise((resolve) => extra.once("close", resolve));
  assert.equal(greeted, false);

  for (const client of clients) client.destroy();
});
