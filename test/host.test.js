const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { test } = require("node:test");

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
const { registered, terminals, exits, userData, settle } = require("./fake-electron");
const { requestPane } = require("../dist/pane-link.js");

test.after(() => fs.rmSync(state, { recursive: true, force: true }));

const HOST = require.resolve("../dist/host.js");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition, what) {
  for (let waited = 0; waited < 2000; waited += 5) {
    if (condition()) return;
    await wait(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// As pixel's bootstrap runs an entry: argv[2] is the first argument after the entry script.
function runHost(address) {
  process.argv = [process.argv[0], HOST, address];
  delete require.cache[HOST];
  require(HOST);
}

function document(name, text) {
  const directory = path.join(userData, name);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "README.md");
  fs.writeFileSync(file, `# ${text}\n`);
  return file;
}

async function ask(address, file, tty, env = {}) {
  await until(() => fs.existsSync(address), "the host to listen");
  const socket = await new Promise((resolve, reject) => {
    const connection = net.createConnection(address, () => resolve(connection));
    connection.on("error", reject);
  });
  return requestPane(socket, { file, tty, env, cliPid: process.pid });
}

const exited = async (count) => {
  await until(() => exits.length === count, `exit number ${count}`);
  return exits.at(-1);
};

const first = path.join(state, "host-a.sock");
const fileA = document("a", "From A");
const fileB = document("b", "From B");

test("requests become panes in one process, each with its own authority and its CLI's environment", async () => {
  runHost(first);
  const a = await ask(first, fileA, "/dev/null", { TERM: "xterm-kitty" });
  const b = await ask(first, fileB, "/dev/zero", { TERM: "xterm-ghostty" });
  assert.equal(a.kind, "opened");
  assert.equal(b.kind, "opened");
  const terminalA = terminals.get("/dev/null");
  const terminalB = terminals.get("/dev/zero");
  assert.notEqual(new URL(terminalA.url).host, new URL(terminalB.url).host);
  assert.deepEqual(terminalA.sessionEnv, { TERM: "xterm-kitty" });
  assert.deepEqual(terminalB.sessionEnv, { TERM: "xterm-ghostty" });
  assert.match(await (await registered.handler(new Request(terminalA.url))).text(), /From A/);
  assert.match(await (await registered.handler(new Request(terminalB.url))).text(), /From B/);
  a.pane.resized();
  await until(() => terminalA.resizes === 1, "the resize");
});

test("a second host on the same address exits 0 and leaves the first serving", async () => {
  const before = exits.length;
  runHost(first);
  assert.equal(await exited(before + 1), 0);
  const c = await ask(first, fileA, "/dev/random");
  assert.equal(c.kind, "opened");
  c.pane.close("SIGTERM");
  assert.deepEqual(await c.pane.ended, { kind: "closed", code: 143 });
});

test("an uncaught exception stops every pane, tells each CLI moved, and exits 1", async () => {
  const a = await ask(first, fileA, "/dev/urandom");
  const b = await ask(first, fileB, "/dev/tty");
  const before = exits.length;
  process.emit("uncaughtException", new Error("boom"));
  assert.deepEqual(await a.pane.ended, { kind: "moved" });
  assert.deepEqual(await b.pane.ended, { kind: "moved" });
  assert.equal(terminals.get("/dev/urandom").stopped, 1);
  assert.equal(await exited(before + 1), 1);
  assert.equal(fs.existsSync(first), false);
  await settle();
});

test("SIGTERM stops every pane with 143, reports closed to each CLI, and exits 143", async () => {
  const second = path.join(state, "host-b.sock");
  runHost(second);
  const a = await ask(second, fileA, "/dev/null");
  const b = await ask(second, fileB, "/dev/zero");
  const before = exits.length;
  process.emit("SIGTERM", "SIGTERM");
  assert.deepEqual(await a.pane.ended, { kind: "closed", code: 143 });
  assert.deepEqual(await b.pane.ended, { kind: "closed", code: 143 });
  assert.equal(await exited(before + 1), 143);
  await settle();
});

test("a request for a file that is not absolute is refused", async () => {
  const third = path.join(state, "host-c.sock");
  runHost(third);
  assert.equal((await ask(third, "a/README.md", "/dev/null")).kind, "refused");
  process.emit("SIGTERM", "SIGTERM");
  await settle();
});
