// sync.ts, the editors' socket, over the engine's node:net and a fake runtime: the runtime owns the socket and frames
// what editors send as lines; the engine sees connections, lines and closes as events.
import type fsModule from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, describe, expect, it, vi } from "vitest";

import { createNet } from "../../src/engine/node-net";
import { FakeRuntime } from "./fake-native";

interface Held {
  runtime?: FakeRuntime;
}

const held = vi.hoisted((): Held => ({}));

vi.mock("node:net", async () => {
  const real = await vi.importActual<typeof fsModule>("node:fs");
  const { FakeRuntime: Runtime } = await import("./fake-native");
  const { createNet: net } = await import("../../src/engine/node-net");
  const runtime = new Runtime(real);
  held.runtime = runtime;
  return { default: net(() => runtime.native) };
});

const { startSync } = await import("../../src/sync");
const { readLines } = await import("../../src/json-lines");

function the<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("the node:net mock did not run");
  return value;
}

const runtime = the(held.runtime);
const fs = await vi.importActual<typeof fsModule>("node:fs");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-net-"));
process.env.XDG_STATE_HOME = state;
afterAll(() => fs.rmSync(state, { recursive: true, force: true }));

describe("sync.ts over the engine's node:net", () => {
  const positions: unknown[] = [];
  const sync = startSync({
    name: 4242,
    onConnect: (reply) => reply({ file: "/doc.md" }),
    onPosition: (position) => positions.push(position),
  });

  it("listens on <state dir>/terminal-markdown-render/<name>.sock", () => {
    const [listen] = runtime.calls("sync.listen");
    expect(String(listen?.[0])).toMatch(/\/terminal-markdown-render\/4242\.sock$/);
  });

  it("tells a new editor the file, and takes its positions line by line", async () => {
    runtime.emit("sync.connected", { client: 7 });
    expect(sync.hasClients()).toBe(true);
    await vi.waitFor(() => expect(runtime.calls("sync.send")).toEqual([[7, '{"file":"/doc.md"}']]));
    runtime.emit("sync.line", { client: 7, line: '{"file":"/doc.md","line":12}' });
    runtime.emit("sync.line", { client: 7, line: "not json" });
    runtime.emit("sync.line", { client: 7, line: '{"file":"/doc.md","line":3}' });
    expect(positions).toEqual([
      { file: "/doc.md", line: 12 },
      { file: "/doc.md", line: 3 },
    ]);
  });

  it("sends every editor the top line, each as one line", async () => {
    runtime.emit("sync.connected", { client: 8 });
    sync.send({ file: "/doc.md", line: 40 });
    await vi.waitFor(() =>
      expect(runtime.calls("sync.send").slice(-2)).toEqual([
        [7, '{"file":"/doc.md","line":40}'],
        [8, '{"file":"/doc.md","line":40}'],
      ]),
    );
  });

  it("forgets an editor the runtime says has gone", () => {
    runtime.emit("sync.closed", { client: 7 });
    runtime.emit("sync.closed", { client: 8 });
    expect(sync.hasClients()).toBe(false);
  });

  it("closes the socket and stops hearing events once closed", () => {
    sync.close();
    expect(runtime.calls("sync.close")).toHaveLength(1);
    runtime.emit("sync.connected", { client: 9 });
    expect(sync.hasClients()).toBe(false);
  });
});

describe("the engine's node:net socket", () => {
  it("drops a client it destroys, and sends nothing after", async () => {
    const runtime = new FakeRuntime(fs);
    const net = createNet(() => runtime.native);
    const sockets: InstanceType<typeof net.Socket>[] = [];
    net.createServer((socket) => sockets.push(socket)).listen("/tmp/x.sock");
    runtime.emit("sync.connected", { client: 3 });
    const [socket] = sockets;
    let closed = 0;
    socket?.on("close", () => (closed += 1));
    socket?.destroy();
    expect(socket?.write("late\n")).toBe(false);
    await vi.waitFor(() => expect(runtime.calls("sync.drop")).toEqual([[3]]));
    expect(runtime.calls("sync.send")).toEqual([]);
    expect(closed).toBe(1);
  });

  it("refuses a connection past maxConnections", async () => {
    const runtime = new FakeRuntime(fs);
    const net = createNet(() => runtime.native);
    const server = net.createServer(() => {});
    server.maxConnections = 1;
    server.listen("/tmp/x.sock");
    runtime.emit("sync.connected", { client: 1 });
    runtime.emit("sync.connected", { client: 2 });
    await vi.waitFor(() => expect(runtime.calls("sync.drop")).toEqual([[2]]));
  });

  it("hands json-lines each line the runtime framed, with its multi-byte characters whole", () => {
    const runtime = new FakeRuntime(fs);
    const net = createNet(() => runtime.native);
    const lines: string[] = [];
    net.createServer((socket) => readLines(socket, 1024, (line) => lines.push(line))).listen("/tmp/x.sock");
    runtime.emit("sync.connected", { client: 1 });
    runtime.emit("sync.line", { client: 1, line: '{"file":"/zażółć 😀.md","line":2}' });
    expect(lines).toEqual(['{"file":"/zażółć 😀.md","line":2}']);
  });
});
