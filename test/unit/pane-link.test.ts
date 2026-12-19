import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterAll, test } from "vitest";

import { requestPane, servePanes } from "../../src/pane-link";

// Cleanups registered by tests and helpers, run once the file's tests are done.
const later: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of later.reverse()) await cleanup();
});

// A short directory: a Unix socket path must stay under about 100 bytes.
const directory = fs.mkdtempSync("/tmp/tmr-");
later.push(() => fs.rmSync(directory, { recursive: true, force: true }));

const TTY = "/dev/null";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let addresses = 0;

function paneRequest(overrides = {}) {
  return { file: "/notes/a.md", tty: TTY, env: { TERM: "xterm-kitty" }, cliPid: 4242, ...overrides };
}

async function until(condition, what) {
  for (let waited = 0; waited < 2000; waited += 5) {
    if (condition()) return;
    await wait(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// The host end with an opener that records what reaches it. `prepare` may be replaced to hold or refuse.
async function host({ prepare, open, now } = {}) {
  const seen = { prepared: [], panes: [], connections: [] };
  const opener = {
    async prepare(request) {
      seen.prepared.push(request);
      return prepare ? prepare(request) : { kind: "ready", prepared: request };
    },
    open(prepared, report) {
      if (open) return open(prepared, report);
      const pane = {
        request: prepared,
        report,
        calls: [],
        resized: () => pane.calls.push("resized"),
        stop: (reason) => pane.calls.push(reason),
      };
      seen.panes.push(pane);
      return { kind: "opened", pane };
    },
  };
  const address = path.join(directory, `${++addresses}.sock`);
  const server = net.createServer();
  server.on("connection", (socket) => seen.connections.push(socket));
  const service = servePanes(server, opener, now);
  await new Promise((resolve) => server.listen(address, resolve));
  later.push(() => server.close());
  return { address, server, service, seen };
}

function connect(address) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(address, () => resolve(socket));
    socket.on("error", reject);
  });
}

const ended = (socket) => new Promise((resolve) => (socket.destroyed ? resolve() : socket.once("close", resolve)));

// Sends raw lines and collects every line the host writes until it ends the connection.
async function exchange(address, chunks) {
  const socket = await connect(address);
  let received = "";
  socket.on("data", (data) => (received += data));
  for (const chunk of chunks) socket.write(chunk);
  await ended(socket);
  return received
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line));
}

const openLine = (fields) => `${JSON.stringify({ op: "open", expires: Date.now() + 5000, ...fields })}\n`;

test("an open request reaches the host as it was sent, and opened then closed(code) end the connection", async () => {
  const { address, seen } = await host();
  const socket = await connect(address);
  const sent = paneRequest({ env: { TERM: "xterm-kitty", PIXEL_FPS: "60" } });
  const answer = await requestPane(socket, sent);
  assert.equal(answer.kind, "opened");
  assert.deepEqual(seen.prepared, [sent]);

  seen.panes[0].report.closed(3);
  assert.deepEqual(await answer.pane.ended, { kind: "closed", code: 3 });
  await ended(socket);
});

test("moved reaches the CLI as moved", async () => {
  const { address, seen } = await host();
  const socket = await connect(address);
  const answer = await requestPane(socket, paneRequest());
  seen.panes[0].report.moved();
  assert.deepEqual(await answer.pane.ended, { kind: "moved" });
  await ended(socket);
});

test("a pane reports once: a second ending is not sent", async () => {
  const { address, seen } = await host();
  const lines = exchange(address, [openLine({ file: "/a.md", tty: TTY, env: {}, cliPid: 7 })]);
  await until(() => seen.panes.length === 1, "the pane");
  seen.panes[0].report.closed(1);
  seen.panes[0].report.moved();
  seen.panes[0].report.closed(2);
  assert.deepEqual(await lines, [{ ev: "opened" }, { ev: "closed", code: 1 }]);
});

test("resize and close(signal) reach the pane in order, as a signal close reason", async () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    const { address, seen } = await host();
    const answer = await requestPane(await connect(address), paneRequest());
    answer.pane.resized();
    answer.pane.close(signal);
    answer.pane.close(signal);
    await until(() => seen.panes[0].calls.length === 2, "both messages");
    await wait(20);
    assert.deepEqual(seen.panes[0].calls, ["resized", { kind: "signal", signal }]);
    answer.pane.abandon();
  }
});

test("a refusal from prepare or from open reaches the CLI, and prepare's refusal never opens", async () => {
  const refusedEarly = await host({ prepare: async () => ({ kind: "refused", because: "no display" }) });
  assert.deepEqual(await requestPane(await connect(refusedEarly.address), paneRequest()), {
    kind: "refused",
    because: "no display",
  });
  assert.equal(refusedEarly.seen.panes.length, 0);

  const refusedLate = await host({ open: () => ({ kind: "refused", because: "the process is closing" }) });
  assert.deepEqual(await requestPane(await connect(refusedLate.address), paneRequest()), {
    kind: "refused",
    because: "the process is closing",
  });
});

test("an invalid first line is refused at once, and the opener never sees it", async () => {
  const { address, seen } = await host();
  const valid = { file: "/a.md", tty: TTY, env: {}, cliPid: 7 };
  const invalid = [
    "not json\n",
    `${JSON.stringify({ op: "resize" })}\n`,
    `${JSON.stringify({ op: "open", ...valid })}\n`,
    openLine({ ...valid, file: "notes/a.md" }),
    openLine({ ...valid, file: 3 }),
    openLine({ ...valid, tty: "/tmp" }),
    openLine({ ...valid, tty: "/dev" }),
    openLine({ ...valid, tty: "/dev/../dev/null" }),
    openLine({ ...valid, tty: "/dev/no-such-terminal" }),
    openLine({ ...valid, tty: "null" }),
    openLine({ ...valid, cliPid: 0 }),
    openLine({ ...valid, cliPid: -4 }),
    openLine({ ...valid, cliPid: 1.5 }),
    openLine({ ...valid, cliPid: "42" }),
    openLine({ ...valid, env: { TERM: 1 } }),
    openLine({ ...valid, env: ["TERM"] }),
    openLine({ ...valid, env: null }),
    openLine({ ...valid, expires: "soon" }),
  ];
  for (const line of invalid) {
    const lines = await exchange(address, [line]);
    assert.equal(lines.length, 1, line);
    assert.equal(lines[0].ev, "refused", line);
    assert.equal(typeof lines[0].because, "string", line);
  }
  assert.deepEqual(seen.prepared, []);
});

test("a request that expired during prepare is refused and never opened", async () => {
  let clock = 1_000_000;
  const now = () => clock;
  const { address, seen } = await host({
    now,
    prepare: async (request) => {
      clock += 5000;
      return { kind: "ready", prepared: request };
    },
  });
  const answer = await requestPane(await connect(address), paneRequest(), { answerWithinMs: 5000, now });
  assert.equal(answer.kind, "refused");
  assert.equal(seen.panes.length, 0);
});

test("a request whose connection ended during prepare is never opened", async () => {
  let release;
  const { address, server, seen } = await host({
    prepare: (request) => new Promise((resolve) => (release = () => resolve({ kind: "ready", prepared: request }))),
  });
  const socket = await connect(address);
  void requestPane(socket, paneRequest());
  await until(() => release !== undefined, "prepare");
  socket.destroy();
  await until(() => seen.connections[0].destroyed, "the host to see the connection end");
  release();
  await wait(20);
  assert.equal(seen.panes.length, 0);
  assert.equal(await new Promise((resolve) => server.getConnections((_error, count) => resolve(count))), 0);
});

test("a CLI that hears nothing by the deadline gives up: lost once the host closed, and the host never opens", async () => {
  let release;
  const { address, seen } = await host({
    prepare: (request) => new Promise((resolve) => (release = () => resolve({ kind: "ready", prepared: request }))),
  });
  const socket = await connect(address);
  const answer = await requestPane(socket, paneRequest(), { answerWithinMs: 50 });
  assert.deepEqual(answer, { kind: "lost" });
  assert.equal(socket.destroyed, true);
  release();
  await wait(20);
  assert.equal(seen.panes.length, 0);
});

// Stands in for a host whose synchronous open() ran past the deadline: it sees the CLI's end only afterwards.
async function lateHost(onEnd) {
  const address = path.join(directory, `${++addresses}.sock`);
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    socket.on("error", () => {});
    socket.resume();
    socket.on("end", () => onEnd(socket));
  });
  await new Promise((resolve) => server.listen(address, resolve));
  later.push(() => server.close());
  return address;
}

test("an opened that arrives after the deadline is not acted on: the CLI waits for the host to close and answers lost", async () => {
  const address = await lateHost((socket) => {
    socket.write(`${JSON.stringify({ ev: "opened" })}\n`);
    setTimeout(() => socket.end(), 100);
  });
  const socket = await connect(address);
  const asked = Date.now();
  const answer = await requestPane(socket, paneRequest(), { answerWithinMs: 50 });
  assert.deepEqual(answer, { kind: "lost" });
  assert.ok(Date.now() - asked >= 650, `answered after ${Date.now() - asked} ms, before the host closed`);
  assert.equal(socket.destroyed, true);
});

test("a host that never closes after the deadline is given up a second later as stuck", async () => {
  const address = await lateHost(() => {});
  const socket = await connect(address);
  const asked = Date.now();
  const answer = await requestPane(socket, paneRequest(), { answerWithinMs: 50 });
  assert.deepEqual(answer, { kind: "stuck" });
  assert.ok(Date.now() - asked >= 1500, `answered after ${Date.now() - asked} ms`);
  assert.equal(socket.destroyed, true);
});

test("the CLI end ending the connection stops that pane once, as owner-gone, and the other pane stays", async () => {
  const { address, seen } = await host();
  const first = await requestPane(await connect(address), paneRequest());
  const second = await requestPane(await connect(address), paneRequest({ cliPid: 4343 }));
  first.pane.abandon();
  assert.deepEqual(await first.pane.ended, { kind: "lost" });
  await until(() => seen.panes[0].calls.length === 1, "the stop");
  second.pane.resized();
  await until(() => seen.panes[1].calls.length === 1, "the resize");
  assert.deepEqual(seen.panes[0].calls, [{ kind: "owner-gone" }]);
  assert.deepEqual(seen.panes[1].calls, ["resized"]);
  second.pane.abandon();
});

test("a pane that closed is not stopped again when its connection ends", async () => {
  const { address, seen } = await host();
  const answer = await requestPane(await connect(address), paneRequest());
  seen.panes[0].report.closed(0);
  await answer.pane.ended;
  await until(() => seen.connections[0].destroyed, "the connection to end");
  assert.deepEqual(seen.panes[0].calls, []);
});

test("the host going away gives lost: before an answer, and after opened", async () => {
  const silent = net.createServer((socket) => socket.on("data", () => socket.destroy()));
  const address = path.join(directory, `${++addresses}.sock`);
  await new Promise((resolve) => silent.listen(address, resolve));
  assert.deepEqual(await requestPane(await connect(address), paneRequest()), { kind: "lost" });
  silent.close();

  const live = await host();
  const answer = await requestPane(await connect(live.address), paneRequest());
  live.seen.connections[0].destroy();
  assert.deepEqual(await answer.pane.ended, { kind: "lost" });
});

test("after opened, lines that are not messages are ignored", async () => {
  const { address, seen } = await host();
  const socket = await connect(address);
  socket.write(openLine({ file: "/a.md", tty: TTY, env: {}, cliPid: 7 }));
  await until(() => seen.panes.length === 1, "the pane");
  socket.write('nonsense\n{}\n{"op":"close","signal":"SIGKILL"}\n{"op":"open"}\n{"op":"resize"}\n');
  await until(() => seen.panes[0].calls.length === 1, "the resize");
  assert.deepEqual(seen.panes[0].calls, ["resized"]);
  socket.destroy();
});

test("a request split inside a multibyte character parses", async () => {
  const { address, seen } = await host();
  const line = Buffer.from(openLine({ file: "/notatki/żółw.md", tty: TTY, env: {}, cliPid: 7 }));
  const middle = line.indexOf(Buffer.from("ż")) + 1;
  const socket = await connect(address);
  socket.write(line.subarray(0, middle));
  await wait(20);
  socket.write(line.subarray(middle));
  await until(() => seen.panes.length === 1, "the pane");
  assert.equal(seen.panes[0].request.file, "/notatki/żółw.md");
  socket.destroy();
});

test("a line over the size limit ends that connection only", async () => {
  const { address, seen } = await host();
  const flooding = await connect(address);
  flooding.on("error", () => {});
  const first = await requestPane(flooding, paneRequest());
  const second = await requestPane(await connect(address), paneRequest({ cliPid: 4343 }));
  flooding.write(Buffer.alloc(2 * 1024 * 1024, 0x61));
  assert.deepEqual(await first.pane.ended, { kind: "lost" });
  await until(() => seen.panes[0].calls.length === 1, "the stop");
  second.pane.resized();
  await until(() => seen.panes[1].calls.length === 1, "the resize");
  assert.deepEqual(seen.panes[0].calls, [{ kind: "owner-gone" }]);
  assert.deepEqual(seen.panes[1].calls, ["resized"]);
  second.pane.abandon();
});

test("waiting requests are refused when the host stops taking panes, and never opened", async () => {
  let release;
  const { address, service, seen } = await host({
    prepare: (request) => new Promise((resolve) => (release = () => resolve({ kind: "ready", prepared: request }))),
  });
  const answer = requestPane(await connect(address), paneRequest());
  await until(() => release !== undefined, "prepare");
  service.refuseWaiting("the process is closing");
  assert.deepEqual(await answer, { kind: "refused", because: "the process is closing" });
  release();
  await wait(20);
  assert.equal(seen.panes.length, 0);
});
