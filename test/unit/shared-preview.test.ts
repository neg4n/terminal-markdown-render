import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterAll, test } from "vitest";

// Cleanups registered by tests and helpers, run once the file's tests are done.
const later: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of later.reverse()) await cleanup();
});

// A short directory: a Unix socket path must stay under about 100 bytes.
const directory = fs.mkdtempSync("/tmp/tmr-");
later.push(() => fs.rmSync(directory, { recursive: true, force: true }));

import { showInSharedHost, previewShared } from "../../src/shared-preview";

const LOG = "/state/pixel/logs/terminal-markdown-render.stderr.log";
const SIGNALS = ["SIGWINCH", "SIGINT", "SIGTERM", "SIGHUP"];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let addresses = 0;

async function until(condition, what) {
  for (let waited = 0; waited < 2000; waited += 5) {
    if (condition()) return;
    await wait(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// Stands in for a host: records each line a CLI sends and answers through `answer(message, reply)`.
function fakeHost(
  answer = (message, reply) => message.op === "open" && reply({ ev: "opened" }),
  { allowHalfOpen = false, within = directory } = {},
) {
  const address = path.join(within, `host-${++addresses}.sock`);
  const received = [];
  const connections = [];
  const server = net.createServer({ allowHalfOpen }, (socket) => {
    connections.push(socket);
    socket.on("error", () => {});
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const message = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        received.push(message);
        answer(message, (reply) => socket.write(`${JSON.stringify(reply)}\n`), socket);
      }
    });
  });
  const listen = () => new Promise((resolve) => server.listen(address, resolve));
  later.push(() => {
    for (const socket of connections) socket.destroy();
    server.close();
  });
  return { address, received, connections, listen, server };
}

function cli(overrides = {}) {
  const said = [];
  const signals = new EventEmitter();
  let resets = 0;
  let starts = 0;
  const killed = [];
  const means = {
    kill: (pid, signal) => killed.push([pid, signal]),
    answerWithinMs: 5000,
    start: () => {
      starts += 1;
      return { exited: new Promise(() => {}) };
    },
    reset: () => (resets += 1),
    say: (line) => said.push(line),
    log: LOG,
    startWithinMs: 10_000,
    graceMs: 3000,
    ...overrides,
  };
  const showing = { file: "/notes/a.md", tty: "/dev/null", env: { TERM: "xterm-kitty" }, pid: 4242, signals };
  return {
    show: (address) => showInSharedHost(showing, address, means),
    signals,
    said,
    resets: () => resets,
    starts: () => starts,
    killed,
  };
}

function assertNoSignalListeners(signals) {
  for (const signal of SIGNALS) assert.equal(signals.listenerCount(signal), 0, signal);
}

test("a host that already listens is used and none is started", async () => {
  const host = fakeHost((message, reply) => message.op === "open" && reply({ ev: "opened" }));
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  assert.equal(host.received[0].op, "open");
  assert.equal(host.received[0].file, "/notes/a.md");
  assert.equal(host.received[0].tty, "/dev/null");
  assert.equal(host.received[0].cliPid, 4242);
  assert.deepEqual(host.received[0].env, { TERM: "xterm-kitty" });
  host.connections[0].end(`${JSON.stringify({ ev: "closed", code: 0 })}\n`);
  assert.deepEqual(await shown, { kind: "closed", code: 0 });
  assert.equal(preview.starts(), 0);
  assert.equal(preview.resets(), 0);
  assert.deepEqual(preview.said, []);
  assertNoSignalListeners(preview.signals);
});

test("with no host, one is started once and used as soon as it listens", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") {
      reply({ ev: "opened" });
      reply({ ev: "closed", code: 0 });
    }
  });
  let starts = 0;
  const preview = cli({
    start: () => {
      starts += 1;
      setTimeout(() => void host.listen(), 150);
      return { exited: new Promise(() => {}) };
    },
  });
  assert.deepEqual(await preview.show(host.address), { kind: "closed", code: 0 });
  assert.equal(starts, 1);
});

test("a started host that exits without listening gives alone long before the limit", async () => {
  const host = fakeHost();
  const preview = cli({ start: () => ({ exited: wait(50) }), startWithinMs: 5000 });
  const started = Date.now();
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.equal(preview.resets(), 0);
});

test("a started host that never listens gives alone at the limit", async () => {
  const host = fakeHost();
  const preview = cli({ startWithinMs: 300 });
  const started = Date.now();
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.ok(Date.now() - started >= 300);
  assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`);
  assert.equal(preview.starts(), 1);
});

test("a starter that throws gives alone", async () => {
  const host = fakeHost();
  const preview = cli({
    start: () => {
      throw new Error("no Electron here");
    },
  });
  assert.equal((await preview.show(host.address)).kind, "alone");
});

test("a refused request gives alone and leaves the terminal alone", async () => {
  const host = fakeHost((message, reply) => message.op === "open" && reply({ ev: "refused", because: "closing" }));
  await host.listen();
  const preview = cli();
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.equal(preview.resets(), 0);
  assertNoSignalListeners(preview.signals);
});

test("a preview that ends with a code other than 0 prints pixel's crash line", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") {
      reply({ ev: "opened" });
      reply({ ev: "closed", code: 1 });
    }
  });
  await host.listen();
  const preview = cli();
  assert.deepEqual(await preview.show(host.address), { kind: "closed", code: 1 });
  assert.deepEqual(preview.said, [`pixel crashed (exit code 1). Full logs: ${LOG}\n`]);
  assert.equal(preview.resets(), 0);
});

test("a resize of the terminal reaches the host", async () => {
  const host = fakeHost();
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.connections.length === 1 && host.received.length === 1, "the request");
  await wait(20);
  preview.signals.emit("SIGWINCH", "SIGWINCH");
  await until(() => host.received.length === 2, "the resize");
  assert.deepEqual(host.received[1], { op: "resize" });
  host.connections[0].end(`${JSON.stringify({ ev: "closed", code: 0 })}\n`);
  await shown;
});

test("SIGTERM is relayed as close and the host's code is returned", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") reply({ ev: "opened" });
    if (message.op === "close") reply({ ev: "closed", code: 143 });
  });
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  await wait(20);
  preview.signals.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(await shown, { kind: "closed", code: 143 });
  assert.deepEqual(host.received[1], { op: "close", signal: "SIGTERM" });
  assert.equal(preview.resets(), 0);
  assertNoSignalListeners(preview.signals);
});

test("a hangup that ends the preview with 129 prints nothing", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") reply({ ev: "opened" });
    if (message.op === "close") reply({ ev: "closed", code: 129 });
  });
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  await wait(20);
  preview.signals.emit("SIGHUP", "SIGHUP");
  assert.deepEqual(await shown, { kind: "closed", code: 129 });
  assert.deepEqual(preview.said, []);
});

test("a host that does not answer a relayed signal is given up after the grace time, and removed", async () => {
  const host = fakeHost();
  await host.listen();
  fs.writeFileSync(pidFile(host.address), "4321");
  const preview = cli({ graceMs: 150 });
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  await wait(20);
  const signalled = Date.now();
  preview.signals.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(await shown, { kind: "closed", code: 143 });
  assert.ok(Date.now() - signalled >= 150);
  assert.equal(preview.resets(), 1);
  assert.deepEqual(preview.said, []);
  assertNoSignalListeners(preview.signals);
  assert.deepEqual(preview.killed, [[4321, "SIGKILL"]]);
  assert.equal(fs.existsSync(host.address), false);
  assert.equal(fs.existsSync(pidFile(host.address)), false);
});

test("a second signal gives up at once, without removing the host", async () => {
  const host = fakeHost();
  await host.listen();
  fs.writeFileSync(pidFile(host.address), "4321");
  const preview = cli({ graceMs: 10_000 });
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  await wait(20);
  const signalled = Date.now();
  preview.signals.emit("SIGTERM", "SIGTERM");
  preview.signals.emit("SIGINT", "SIGINT");
  assert.deepEqual(await shown, { kind: "closed", code: 143 });
  assert.ok(Date.now() - signalled < 1000);
  assert.equal(preview.resets(), 1);
  assert.deepEqual(preview.killed, []);
  assert.equal(fs.existsSync(host.address), true);
});

test("a host that goes away while showing the preview gives one reset, then alone", async () => {
  const host = fakeHost();
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  await wait(20);
  host.connections[0].destroy();
  const outcome = await shown;
  assert.equal(outcome.kind, "alone");
  assert.equal(preview.resets(), 1);
  assertNoSignalListeners(preview.signals);
});

test("a host that gives the pane back gives alone without a reset", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") {
      reply({ ev: "opened" });
      reply({ ev: "moved" });
    }
  });
  await host.listen();
  const preview = cli();
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.equal(preview.resets(), 0);
  assert.deepEqual(preview.said, []);
});

test("a host that goes away before it answers gives one reset, then alone", async () => {
  const host = fakeHost((message, _reply, socket) => message.op === "open" && socket.destroy());
  await host.listen();
  const preview = cli();
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.equal(preview.resets(), 1);
  assertNoSignalListeners(preview.signals);
});

test("a stop signal before the host answered is relayed once it opens, and the host's code is returned", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") setTimeout(() => reply({ ev: "opened" }), 150);
    if (message.op === "close") reply({ ev: "closed", code: 143 });
  });
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  preview.signals.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(await shown, { kind: "closed", code: 143 });
  assert.deepEqual(host.received.slice(1), [{ op: "close", signal: "SIGTERM" }]);
  assert.equal(preview.resets(), 0);
});

test("a resize before the host answered reaches it once it opens", async () => {
  const host = fakeHost((message, reply) => {
    if (message.op === "open") setTimeout(() => reply({ ev: "opened" }), 150);
    if (message.op === "resize") reply({ ev: "closed", code: 0 });
  });
  await host.listen();
  const preview = cli();
  const shown = preview.show(host.address);
  await until(() => host.received.length === 1, "the request");
  preview.signals.emit("SIGWINCH", "SIGWINCH");
  preview.signals.emit("SIGWINCH", "SIGWINCH");
  assert.deepEqual(await shown, { kind: "closed", code: 0 });
  assert.deepEqual(host.received.slice(1), [{ op: "resize" }]);
});

const pidFile = (address) => address.replace(/\.sock$/, ".pid");

test("a host that neither answers by the deadline nor closes when asked is removed, and the terminal reset", async () => {
  const host = fakeHost(() => {}, { allowHalfOpen: true });
  await host.listen();
  fs.writeFileSync(pidFile(host.address), "4321");
  const preview = cli({ answerWithinMs: 50 });
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.equal(preview.resets(), 1);
  assert.deepEqual(preview.killed, [[4321, "SIGKILL"]]);
  assert.equal(fs.existsSync(host.address), false);
  assert.equal(fs.existsSync(pidFile(host.address)), false);
  assertNoSignalListeners(preview.signals);
});

test("a host that opens after the deadline but closes when asked is reset after and left running", async () => {
  const host = fakeHost(() => {}, { allowHalfOpen: true });
  host.server.on("connection", (socket) =>
    socket.on("end", () => {
      socket.write(`${JSON.stringify({ ev: "opened" })}\n`);
      socket.end();
    }),
  );
  await host.listen();
  fs.writeFileSync(pidFile(host.address), "4321");
  const preview = cli({ answerWithinMs: 50 });
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.equal(preview.resets(), 1);
  assert.deepEqual(preview.killed, []);
  assert.equal(fs.existsSync(host.address), true);
  assert.equal(host.received.length, 1);
});

test("a state directory other users can reach is not used: alone, without connecting or starting a host", async () => {
  const open = fs.mkdtempSync("/tmp/tmr-");
  later.push(() => fs.rmSync(open, { recursive: true, force: true }));
  fs.chmodSync(open, 0o770);
  const host = fakeHost(undefined, { within: open });
  await host.listen();
  const preview = cli();
  const outcome = await preview.show(host.address);
  assert.equal(outcome.kind, "alone");
  assert.equal(host.connections.length, 0);
  assert.equal(preview.starts(), 0);
});

test("previewShared stays out of the way unless sharing was asked for", async () => {
  const before = process.env.TERMINAL_MARKDOWN_RENDER_SHARE;
  delete process.env.TERMINAL_MARKDOWN_RENDER_SHARE;
  try {
    assert.equal((await previewShared("/notes/a.md")).kind, "alone");
  } finally {
    if (before !== undefined) process.env.TERMINAL_MARKDOWN_RENDER_SHARE = before;
  }
});
