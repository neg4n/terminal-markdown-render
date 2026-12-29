import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { servePlugin } from "../../src/rex/plugin";
import type { PreviewExit, PreviewSpec } from "../../src/rex/preview-process";

// The plugin between two in-memory pipes and a real data socket, with apps that start no process.

const directory = fs.mkdtempSync("/tmp/tmr-");
const endpoint = path.join(directory, "rex.sock");
const terminals: net.Socket[] = [];
// Rex does not close its side when the plugin ends its own.
const server = net.createServer({ allowHalfOpen: true }, (socket) => {
  socket.on("error", () => {});
  socket.resume();
  terminals.push(socket);
});
server.listen(endpoint);
await once(server, "listening");
afterAll(() => {
  for (const socket of terminals) socket.destroy();
  server.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

const HELLO = { type: "hello", api_revision: 69, rex_version: "1.1.0-preview.4", data_endpoint: endpoint };
const TERMINAL = {
  type: "terminal.open",
  stream_id: 1,
  token: "ddMB0ZgQPH6OSY7_tm5_4w",
  size: { columns: 80, rows: 24, cell_width: 8, cell_height: 16 },
  env: [],
};

interface FakeApp {
  readonly spec: PreviewSpec;
  stopped: boolean;
  leave(exit: PreviewExit): void;
}

function plugin(exitsWhenStopped = true) {
  const input = new PassThrough();
  const output = new PassThrough();
  const apps: FakeApp[] = [];
  const logged: string[] = [];
  const written: any[] = [];
  let waiting: (() => void)[] = [];
  let rest = "";
  output.on("data", (data) => {
    const lines = (rest + data).split("\n");
    rest = lines.pop()!;
    written.push(...lines.map((line) => JSON.parse(line)));
    for (const wake of waiting.splice(0)) wake();
  });
  const exited = new Promise<number>((exit) =>
    servePlugin({
      input,
      output,
      version: "1.2.3",
      log: (line) => logged.push(line),
      exit,
      start(spec) {
        let leave = (_exit: PreviewExit): void => {};
        const exited = new Promise<PreviewExit>((resolve) => (leave = resolve));
        const app: FakeApp = { spec, stopped: false, leave };
        apps.push(app);
        return {
          exited,
          scrollTo() {},
          resize() {},
          stop() {
            app.stopped = true;
            if (exitsWhenStopped) leave({ kind: "quit" });
          },
        };
      },
    }),
  );
  let id = 0;
  const say = (message: object): void => void input.write(`${JSON.stringify(message)}\n`);
  async function find(matches: (message: any) => boolean): Promise<any> {
    for (;;) {
      const found = written.find(matches);
      if (found) return found;
      await new Promise<void>((wake) => waiting.push(wake));
    }
  }
  return {
    input,
    apps,
    logged,
    written,
    exited,
    say,
    find,
    async ask(message: object): Promise<any> {
      const own = ++id;
      say({ ...message, id: own });
      const reply = await find((sent) => sent.type === "reply" && sent.id === own);
      expect(written.filter((sent) => sent.type === "reply" && sent.id === own)).toHaveLength(1);
      return reply;
    },
  };
}

type Plugin = ReturnType<typeof plugin>;
let rex: Plugin;
beforeEach(() => {
  rex = plugin();
  rex.say(HELLO);
});

const create = (id: string, file?: string): object => ({ type: "block.create", block_id: id, options: file && { path: file } });
const callOf = (id: string, method: string, args: object = {}): object => ({ type: "block.call", block_id: id, method, args });

describe("the start", () => {
  it("welcomes Rex, and a newer Rex too, with the revision that was tried", async () => {
    expect(await rex.find((sent) => sent.type === "welcome")).toMatchObject({ api_revision: 69, version: "1.2.3" });
    const newer = plugin();
    newer.say({ ...HELLO, api_revision: 80 });
    expect(await newer.find((sent) => sent.type === "welcome")).toMatchObject({ api_revision: 69 });
    expect(newer.logged).toHaveLength(1);
  });

  it("refuses an older Rex, says which one it needs, and leaves", async () => {
    const old = plugin();
    old.say({ ...HELLO, api_revision: 64 });
    expect(await old.exited).toBe(1);
    expect(old.written).toEqual([{ type: "bye", reason: "needs Rex 1.1.0-preview.4 or later" }]);
  });
});

describe("requests", () => {
  it("answers each, with an error for what it does not know", async () => {
    expect(await rex.ask({ type: "ping" })).not.toHaveProperty("error");
    expect(await rex.ask({ type: "data.open" })).toMatchObject({ error: { code: "not_found" } });
    expect(await rex.ask(callOf("block:nobody", "where"))).toMatchObject({ error: { code: "not_found" } });
    await rex.ask(create("block:1"));
    expect(await rex.ask(callOf("block:1", "scroll_to_line", { line: 3 }))).toMatchObject({ error: { code: "conflict" } });
    expect(await rex.ask(callOf("block:1", "where"))).toMatchObject({ result: { file: null } });
  });

  it("answers a request that throws, and goes on", async () => {
    await rex.ask(create("block:1", "/docs/a.md"));
    const reply = await rex.ask({ type: "block.snapshot", block_id: "block:1", dir: path.join(directory, "missing") });
    expect(reply).toMatchObject({ error: { code: "internal" } });
    expect(await rex.ask({ type: "ping" })).not.toHaveProperty("error");
  });

  it("acknowledges events", async () => {
    rex.say({ type: "block.event", block_id: "block:1", seq: 6, event: {} });
    expect(await rex.find((sent) => sent.type === "ack")).toEqual({ type: "ack", block_id: "block:1", seq: 6 });
  });

  it("knows a file by a link to it", async () => {
    const real = path.join(directory, "real.md");
    const linked = path.join(directory, "linked.md");
    fs.writeFileSync(real, "# Real\n");
    fs.symlinkSync(real, linked);
    await rex.ask(create("block:1", real));
    await rex.ask(callOf("block:1", "scroll_to_line", { line: 7 }));
    await rex.ask(callOf("block:1", "open", { items: [{ kind: "file", path: linked }], index: 0 }));
    expect(await rex.ask(callOf("block:1", "where"))).toMatchObject({ result: { file: real, line: 7 } });
  });
});

describe("a snapshot", () => {
  const restore = (dir: string, options?: object): object => ({ type: "block.restore", block_id: "block:2", dir, options });

  it("brings a block back at its file and line", async () => {
    const dir = fs.mkdtempSync(path.join(directory, "snapshot-"));
    await rex.ask(create("block:1", "/docs/a.md"));
    await rex.ask(callOf("block:1", "scroll_to_line", { line: 33 }));
    await rex.ask({ type: "block.snapshot", block_id: "block:1", dir });
    // The file the block was made with is not the one it showed last.
    await rex.ask(restore(dir, { path: "/docs/first.md" }));
    expect(await rex.ask(callOf("block:2", "where"))).toMatchObject({ result: { file: "/docs/a.md", line: 33 } });
  });

  it("of a block with no file brings back a block with no file", async () => {
    const dir = fs.mkdtempSync(path.join(directory, "snapshot-"));
    await rex.ask(create("block:1"));
    expect(await rex.ask({ type: "block.snapshot", block_id: "block:1", dir })).not.toHaveProperty("error");
    await rex.ask(restore(dir));
    expect((await rex.ask(callOf("block:2", "where"))).result).toEqual({ file: null });
  });

  it("that is missing or damaged gives the file from the options, or none", async () => {
    const dir = fs.mkdtempSync(path.join(directory, "snapshot-"));
    const where = async (options?: object): Promise<unknown> => {
      expect(await rex.ask(restore(dir, options))).not.toHaveProperty("error");
      return (await rex.ask(callOf("block:2", "where"))).result;
    };
    for (const text of [null, "not json", "{}", '{"file":"relative.md","line":2}']) {
      if (text !== null) fs.writeFileSync(path.join(dir, "state.json"), text);
      expect(await where({ path: "/docs/b.md" })).toEqual({ file: "/docs/b.md", line: 1 });
      expect(await where()).toEqual({ file: null });
    }
  });
});

describe("a terminal that Rex ends", () => {
  const closed = (sent: any): boolean => sent.type === "data.closed" && sent.stream_id === 1;

  it.each([
    ["with its block", { type: "block.close", block_id: "block:1", id: 90 }],
    ["alone", { type: "data.cancel", block_id: "block:1", stream_id: 1, cause: "other" }],
  ])("%s stops the app and is reported once", async (_how, message) => {
    await rex.ask(create("block:1", "/docs/a.md"));
    await rex.ask({ ...TERMINAL, block_id: "block:1" });
    rex.say(message);
    await rex.find(closed);
    expect(rex.apps[0]?.stopped).toBe(true);
    await rex.ask({ type: "ping" });
    expect(rex.written.filter(closed)).toHaveLength(1);
  });
});

describe("the end", () => {
  async function withTerminals(target: Plugin): Promise<void> {
    for (const id of ["block:1", "block:2"]) {
      await target.ask(create(id, "/docs/a.md"));
      await target.ask({ ...TERMINAL, block_id: id });
    }
  }

  it("stops every app, says how each terminal ended, then goodbye", async () => {
    await withTerminals(rex);
    rex.say({ type: "shutdown", grace_ms: 5000 });
    expect(await rex.exited).toBe(0);
    expect(rex.apps.map((app) => app.stopped)).toEqual([true, true]);
    expect(rex.written.slice(-3).map((sent) => sent.type)).toEqual(["data.closed", "data.closed", "bye"]);
  });

  it("waits for the app of a block that was closed just before", async () => {
    const slow = plugin(false);
    slow.say(HELLO);
    await slow.ask(create("block:1", "/docs/a.md"));
    await slow.ask({ ...TERMINAL, block_id: "block:1" });
    await slow.ask({ type: "block.close", block_id: "block:1" });
    slow.say({ type: "shutdown", grace_ms: 60_000 });
    await slow.ask({ type: "ping" });
    expect(slow.apps[0]?.stopped).toBe(true);
    expect(slow.written).not.toContainEqual(expect.objectContaining({ type: "bye" }));
    slow.apps[0]?.leave({ kind: "quit" });
    expect(await slow.exited).toBe(0);
  });

  it("does not wait longer than Rex does for an app that stays", async () => {
    const stuck = plugin(false);
    stuck.say(HELLO);
    await withTerminals(stuck);
    stuck.say({ type: "shutdown", grace_ms: 0 });
    expect(await stuck.exited).toBe(0);
    expect(stuck.written.at(-1)).toMatchObject({ type: "bye" });
  });

  it("comes with an error code when Rex is gone", async () => {
    await withTerminals(rex);
    rex.input.end();
    expect(await rex.exited).toBe(1);
    expect(rex.apps.map((app) => app.stopped)).toEqual([true, true]);
  });
});
