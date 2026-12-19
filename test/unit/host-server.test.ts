import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterAll, test } from "vitest";

import { claimAddress } from "../../src/host-address";
import { serveHost } from "../../src/host-server";
import { requestPane } from "../../src/pane-link";

// Cleanups registered by tests and helpers, run once the file's tests are done.
const later: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of later.reverse()) await cleanup();
});

// A short directory: a Unix socket path must stay under about 100 bytes.
const directory = fs.mkdtempSync("/tmp/tmr-");
later.push(() => fs.rmSync(directory, { recursive: true, force: true }));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let addresses = 0;

async function until(condition, what) {
  for (let waited = 0; waited < 2000; waited += 5) {
    if (condition()) return;
    await wait(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// Resolves to the value, or to "pending" when the promise has not settled within ms.
const within = (promise, ms) => Promise.race([promise, wait(ms).then(() => "pending")]);

// A host with panes that behave like openPane's: stop(code) ends the pane once and reports that code.
async function startHost({ lingerMs = 60_000, checkEveryMs = 60_000, prepare, open } = {}) {
  const address = path.join(directory, `host-${++addresses}.sock`);
  const claim = await claimAddress(address);
  const signals = new EventEmitter();
  const panes = [];
  const hosting = serveHost({
    claim,
    signals,
    log: () => {},
    lingerMs,
    checkEveryMs,
    panes: {
      prepare: prepare ?? (async (request) => ({ kind: "ready", prepared: request })),
      open(request, onClosed) {
        if (open) open(request);
        const pane = {
          request,
          stops: [],
          resizes: 0,
          ended: false,
          resized: () => (pane.resizes += 1),
          stop(code) {
            pane.stops.push(code);
            pane.end(code);
          },
          end(code) {
            if (pane.ended) return;
            pane.ended = true;
            onClosed(code);
          },
        };
        panes.push(pane);
        return pane;
      },
    },
  });
  later.push(async () => {
    hosting.fail();
    await hosting.done;
  });
  return { address, hosting, signals, panes };
}

let cliPids = 1000;

async function cli(address, env = {}) {
  const socket = await new Promise((resolve, reject) => {
    const connection = net.createConnection(address, () => resolve(connection));
    connection.on("error", reject);
  });
  return requestPane(socket, { file: "/notes/a.md", tty: "/dev/null", env, cliPid: ++cliPids });
}

async function opened(address) {
  const answer = await cli(address);
  assert.equal(answer.kind, "opened");
  return answer.pane;
}

test("the CLI hears closed with the code its pane ended with", async () => {
  const { address, panes } = await startHost();
  const pane = await opened(address);
  assert.equal(panes[0].request.tty, "/dev/null");
  panes[0].end(0);
  assert.deepEqual(await pane.ended, { kind: "closed", code: 0 });
});

test("a resize reaches the pane, and a relayed signal stops it with pixel's code for that signal", async () => {
  const { address, panes } = await startHost();
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
    ["SIGINT", 130],
  ]) {
    const pane = await opened(address);
    const hosted = panes.at(-1);
    pane.resized();
    await until(() => hosted.resizes === 1, "the resize");
    pane.close(signal);
    assert.deepEqual(await pane.ended, { kind: "closed", code });
    assert.deepEqual(hosted.stops, [code]);
  }
});

test("a CLI that goes away stops its own pane only", async () => {
  const { address, panes } = await startHost();
  const gone = await opened(address);
  const staying = await opened(address);
  gone.abandon();
  await until(() => panes[0].ended, "the first pane to stop");
  assert.deepEqual(panes[0].stops, [0]);
  assert.deepEqual(panes[1].stops, []);
  staying.resized();
  await until(() => panes[1].resizes === 1, "the resize");
});

test("a pane that cannot open is refused with the reason", async () => {
  const { address } = await startHost({
    open: () => {
      throw new Error("cannot open /dev/null");
    },
  });
  assert.deepEqual(await cli(address), { kind: "refused", because: "cannot open /dev/null" });
});

test("a request carrying a variable only pixel's launcher may set is refused before it is prepared", async () => {
  let prepared = 0;
  const { address, panes } = await startHost({
    prepare: async (request) => {
      prepared += 1;
      return { kind: "ready", prepared: request };
    },
  });
  for (const name of ["PIXEL_EMBED", "PIXEL_TERMINAL_STREAM", "PIXEL_SCREEN_SOCKET"]) {
    const answer = await cli(address, { TERM: "xterm-kitty", [name]: "1" });
    assert.equal(answer.kind, "refused", name);
  }
  assert.equal(prepared, 0);
  assert.equal(panes.length, 0);
  // The terminal's resume token is the pane's own: pixel reads it from the pane's session environment.
  assert.equal((await cli(address, { TERM: "xterm-kitty", PIXEL_FPS: "60", OSC7577_TOKEN: "t".repeat(22) })).kind, "opened");
});

test("a host nobody asks exits after the linger and lets go of its address", async () => {
  const { address, hosting } = await startHost({ lingerMs: 40 });
  assert.equal(await within(hosting.done, 5000), 0);
  assert.equal(fs.existsSync(address), false);
});

test("a host does not linger out while a pane is open, and waits the linger again after the last one leaves", async () => {
  const { address, hosting, panes } = await startHost({ lingerMs: 80 });
  await opened(address);
  await opened(address);
  await wait(160);
  assert.equal(await within(hosting.done, 0), "pending");
  panes[0].end(0);
  await wait(160);
  assert.equal(await within(hosting.done, 0), "pending");
  panes[1].end(0);
  const left = Date.now();
  assert.equal(await within(hosting.done, 5000), 0);
  assert.ok(Date.now() - left >= 70, "exited before the linger");
});

test("a displaced host refuses new panes and exits, without lingering, after its last pane", async () => {
  let release;
  let requests = 0;
  const { address, hosting, panes } = await startHost({
    checkEveryMs: 10,
    prepare: (request) =>
      ++requests === 1
        ? Promise.resolve({ kind: "ready", prepared: request })
        : new Promise((resolve) => (release = () => resolve({ kind: "ready", prepared: request }))),
  });
  await opened(address);
  const waiting = cli(address);
  await until(() => release !== undefined, "the second request to be preparing");

  fs.unlinkSync(address);
  const successor = net.createServer();
  await new Promise((resolve) => successor.listen(address, resolve));
  await wait(50);
  release();
  assert.equal((await waiting).kind, "refused");
  assert.equal(await within(hosting.done, 50), "pending");

  panes[0].end(0);
  assert.equal(await within(hosting.done, 200), 0);
  assert.equal(fs.existsSync(address), true);
  successor.close();
});

test("a stop signal stops every pane with pixel's code for it, reports closed to each CLI, and ends the host", async () => {
  for (const [signal, code] of [
    ["SIGTERM", 143],
    ["SIGHUP", 129],
    ["SIGINT", 130],
  ]) {
    const { address, hosting, signals, panes } = await startHost();
    const first = await opened(address);
    const second = await opened(address);
    signals.emit(signal, signal);
    assert.deepEqual(await first.ended, { kind: "closed", code });
    assert.deepEqual(await second.ended, { kind: "closed", code });
    assert.deepEqual(
      panes.map((pane) => pane.stops),
      [[code], [code]],
    );
    assert.equal(await within(hosting.done, 1000), code);
    assert.equal(fs.existsSync(address), false);
  }
});

test("a failing host stops every pane, tells each CLI moved and never closed, and ends with 1", async () => {
  const { address, hosting, panes } = await startHost();
  const first = await opened(address);
  const second = await opened(address);
  hosting.fail();
  assert.deepEqual(await first.ended, { kind: "moved" });
  assert.deepEqual(await second.ended, { kind: "moved" });
  assert.deepEqual(
    panes.map((pane) => pane.stops),
    [[1], [1]],
  );
  assert.equal(await within(hosting.done, 1000), 1);
});

test("a host whose panes do not stop in time ends anyway", async () => {
  const { address, hosting, signals, panes } = await startHost();
  const pane = await opened(address);
  panes[0].stop = (code) => panes[0].stops.push(code);
  signals.emit("SIGTERM", "SIGTERM");
  assert.equal(await within(hosting.done, 2000), 143);
  assert.deepEqual(panes[0].stops, [143]);
  pane.abandon();
});
