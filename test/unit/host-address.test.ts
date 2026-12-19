import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterAll, test } from "vitest";

import { claimAddress } from "../../src/host-address";

// Cleanups registered by tests and helpers, run once the file's tests are done.
const later: (() => unknown)[] = [];
afterAll(async () => {
  for (const cleanup of later.reverse()) await cleanup();
});

// A short directory: a Unix socket path must stay under about 100 bytes.
const directory = fs.mkdtempSync("/tmp/tmr-");
later.push(() => fs.rmSync(directory, { recursive: true, force: true }));

let addresses = 0;
const nextAddress = () => path.join(directory, `host-${++addresses}.sock`);

const answers = (address) =>
  new Promise((resolve) => {
    const socket = net.createConnection(address, () => {
      socket.destroy();
      resolve(true);
    });
    socket.on("error", () => resolve(false));
  });

const listening = (address) => {
  const server = net.createServer();
  return new Promise((resolve) => server.listen(address, () => resolve(server)));
};

test("a free address is claimed, answers, and is let go on release", async () => {
  const address = nextAddress();
  const claim = await claimAddress(address);
  assert.equal(claim.kind, "claimed");
  assert.equal(claim.stillOurs(), true);
  assert.equal(await answers(address), true);
  claim.release();
  claim.release();
  assert.equal(fs.existsSync(address), false);
});

test("an address a live process answers on is served by another, which keeps it", async () => {
  const address = nextAddress();
  const live = await listening(address);
  assert.deepEqual(await claimAddress(address), { kind: "served by another" });
  assert.equal(await answers(address), true);
  live.close();
});

test("a socket file left by a killed process is claimed", async () => {
  const address = nextAddress();
  const child = spawnSync(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(address)}, () => process.kill(process.pid, "SIGKILL"))`,
  ]);
  assert.equal(child.signal, "SIGKILL");
  assert.equal(fs.existsSync(address), true);
  assert.equal(await answers(address), false);

  const claim = await claimAddress(address);
  assert.equal(claim.kind, "claimed");
  assert.equal(await answers(address), true);
  claim.release();
});

test("once another process takes the path, the claim is no longer ours and release leaves the successor's file", async () => {
  const address = nextAddress();
  const claim = await claimAddress(address);
  fs.unlinkSync(address);
  const successor = await listening(address);
  assert.equal(claim.stillOurs(), false);
  claim.release();
  assert.equal(await answers(address), true);
  successor.close();
});

test("a deleted socket file is no longer ours", async () => {
  const address = nextAddress();
  const claim = await claimAddress(address);
  fs.unlinkSync(address);
  assert.equal(claim.stillOurs(), false);
  claim.release();
});

import { pidFileOf, privateDirectoryProblem, removeStaleHosts, removeStuckHost, socketIdentity } from "../../src/host-address";

const deadSocket = (address) =>
  spawnSync(process.execPath, [
    "-e",
    `require("node:net").createServer().listen(${JSON.stringify(address)}, () => process.kill(process.pid, "SIGKILL"))`,
  ]);

test("a claim writes the host's pid next to its socket and release removes it", async () => {
  const address = nextAddress();
  const claim = await claimAddress(address);
  assert.equal(pidFileOf(address), address.replace(/\.sock$/, ".pid"));
  assert.equal(fs.readFileSync(pidFileOf(address), "utf8"), String(process.pid));
  claim.release();
  assert.equal(fs.existsSync(pidFileOf(address)), false);
});

test("a claim that lost the path leaves the successor's pid file on release", async () => {
  const address = nextAddress();
  const claim = await claimAddress(address);
  fs.unlinkSync(address);
  const successor = await claimAddress(address);
  fs.writeFileSync(pidFileOf(address), "777");
  claim.release();
  assert.equal(fs.readFileSync(pidFileOf(address), "utf8"), "777");
  successor.release();
});

test("EEXIST from listen, as macOS reports for two hosts binding at once, is an address in use", async () => {
  const address = nextAddress();
  const listen = net.Server.prototype.listen;
  let failed = false;
  net.Server.prototype.listen = function (...args) {
    if (failed) return listen.apply(this, args);
    failed = true;
    process.nextTick(() => this.emit("error", Object.assign(new Error("listen EEXIST"), { code: "EEXIST" })));
    return this;
  };
  try {
    const claim = await claimAddress(address);
    assert.equal(claim.kind, "claimed");
    claim.release();
  } finally {
    net.Server.prototype.listen = listen;
  }
});

// A wedged host's socket and pid file, with a fake kill that records what it was asked.
async function stuckHost(pidText) {
  const address = nextAddress();
  const server = await listening(address);
  later.push(() => server.close());
  if (pidText !== undefined) fs.writeFileSync(pidFileOf(address), pidText);
  const killed = [];
  const kill = (pid, signal) => killed.push([pid, signal]);
  return { address, killed, kill };
}

test("a stuck host whose socket is still the one connected to loses its socket and pid file and is killed", async () => {
  const { address, killed, kill } = await stuckHost("4321\n");
  removeStuckHost({ address, connectedTo: socketIdentity(address), kill });
  assert.deepEqual(killed, [[4321, "SIGKILL"]]);
  assert.equal(fs.existsSync(address), false);
  assert.equal(fs.existsSync(pidFileOf(address)), false);
});

test("a pid file that is missing, unreadable or not a positive integer removes and kills nothing", async () => {
  for (const pidText of [undefined, "", "0", "-3", "12abc", "1.5", "99999999999999999999"]) {
    const { address, killed, kill } = await stuckHost(pidText);
    removeStuckHost({ address, connectedTo: socketIdentity(address), kill });
    assert.deepEqual(killed, [], String(pidText));
    assert.equal(fs.existsSync(address), true, String(pidText));
  }
  const unreadable = await stuckHost(undefined);
  fs.mkdirSync(pidFileOf(unreadable.address));
  removeStuckHost({ address: unreadable.address, connectedTo: socketIdentity(unreadable.address), kill: unreadable.kill });
  assert.deepEqual(unreadable.killed, []);
  assert.equal(fs.existsSync(unreadable.address), true);
});

test("a socket replaced since the CLI connected is another host's and is left alone", async () => {
  const { address, killed, kill } = await stuckHost("4321");
  const connectedTo = socketIdentity(address);
  fs.unlinkSync(address);
  const successor = await listening(address);
  removeStuckHost({ address, connectedTo, kill });
  assert.deepEqual(killed, []);
  assert.equal(await answers(address), true);
  assert.equal(fs.readFileSync(pidFileOf(address), "utf8"), "4321");
  successor.close();
});

test("other hosts' sockets that refuse connections go with their pid files; one that answers stays", async () => {
  const own = path.join(fs.mkdtempSync("/tmp/tmr-"), "host-aaaaaaaaaaaa.sock");
  const claim = await claimAddress(own);
  const directoryOf = path.dirname(own);
  const dead = path.join(directoryOf, "host-bbbbbbbbbbbb.sock");
  const live = path.join(directoryOf, "host-cccccccccccc.sock");
  const editor = path.join(directoryOf, "4242.sock");
  deadSocket(dead);
  deadSocket(editor);
  fs.writeFileSync(pidFileOf(dead), "4321");
  const server = await listening(live);
  fs.writeFileSync(pidFileOf(live), "5432");
  await removeStaleHosts(own);
  assert.deepEqual(fs.readdirSync(directoryOf).sort(), [
    "4242.sock",
    "host-aaaaaaaaaaaa.pid",
    "host-aaaaaaaaaaaa.sock",
    "host-cccccccccccc.pid",
    "host-cccccccccccc.sock",
  ]);
  server.close();
  claim.release();
  fs.rmSync(directoryOf, { recursive: true, force: true });
});

test("a state directory is trusted only when it is ours with no group or other permission", () => {
  const parent = fs.mkdtempSync("/tmp/tmr-");
  later.push(() => fs.rmSync(parent, { recursive: true, force: true }));
  const missing = path.join(parent, "state");
  assert.equal(privateDirectoryProblem(missing), null);
  assert.equal(fs.statSync(missing).mode & 0o777, 0o700);
  for (const mode of [0o770, 0o750, 0o705, 0o701]) {
    fs.chmodSync(missing, mode);
    assert.equal(typeof privateDirectoryProblem(missing), "string", mode.toString(8));
  }
  fs.chmodSync(missing, 0o700);
  assert.equal(privateDirectoryProblem(missing), null);
  const file = path.join(parent, "file");
  fs.writeFileSync(file, "");
  fs.chmodSync(file, 0o700);
  assert.equal(typeof privateDirectoryProblem(file), "string");
});
