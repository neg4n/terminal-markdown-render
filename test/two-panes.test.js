const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
const { registered, terminals, nativeTheme, userData, settle } = require("./fake-electron");
const { openPane } = require("../dist/pane.js");
const { startShared } = require("../dist/shared.js");

test.after(() => fs.rmSync(state, { recursive: true, force: true }));

const shared = startShared();
const closed = [];
const sockets = () => fs.readdirSync(path.join(state, "terminal-markdown-render")).sort();

function document(name, text) {
  const directory = path.join(userData, name);
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, "README.md");
  fs.writeFileSync(file, `# ${text}\n`);
  return file;
}

function open(file, tty, livesWith, { env = {}, displayScale = null } = {}) {
  const pane = openPane(
    {
      file,
      authority: shared.nextAuthority(),
      terminal: { kind: "device", tty, env, displayScale },
      livesWith,
      onClosed: (code) => closed.push([tty, code]),
    },
    shared,
  );
  return { pane, terminal: terminals.get(tty) };
}

const request = async (url) => {
  const response = await registered.handler(new Request(url));
  return { status: response.status, body: await response.text() };
};

const withAuthority = (url, authority) => `md://${authority}${new URL(url).pathname}`;

const fileA = document("a", "From A");
const fileB = document("b", "From B");
const a = open(fileA, "/dev/ttys901", process.pid);
const b = open(fileB, "/dev/ttys902", process.ppid);

test("each pane's URL serves that pane's file", async () => {
  assert.notEqual(new URL(a.terminal.url).host, new URL(b.terminal.url).host);
  const shownA = await request(a.terminal.url);
  const shownB = await request(b.terminal.url);
  assert.equal(shownA.status, 200);
  assert.match(shownA.body, /From A/);
  assert.equal(shownB.status, 200);
  assert.match(shownB.body, /From B/);
});

test("a URL whose authority is no pane's gets a bare 404", async () => {
  for (const authority of ["p99", "nobody", "copy"]) {
    assert.deepEqual(await request(withAuthority(a.terminal.url, authority)), { status: 404, body: "" }, authority);
  }
});

test("a link to the other pane's authority does not navigate, one to its own does", () => {
  const authorityA = new URL(a.terminal.url).host;
  assert.equal(a.terminal.willNavigate(b.terminal.url), false);
  assert.equal(a.terminal.willNavigate(withAuthority(pathToFileURL(fileB).href, authorityA)), true);
});

test("each pane has its own editor socket, named after the pid it lives with", () => {
  assert.deepEqual(sockets(), [`${process.pid}.sock`, `${process.ppid}.sock`].sort());
});

test("after one pane stops, its URL is 404 and its socket gone, and the other still serves", async () => {
  a.pane.stop(3);
  assert.deepEqual(closed, [["/dev/ttys901", 3]]);
  assert.equal((await request(a.terminal.url)).status, 404);
  const shownB = await request(b.terminal.url);
  assert.equal(shownB.status, 200);
  assert.match(shownB.body, /From B/);
  assert.deepEqual(sockets(), [`${process.ppid}.sock`]);
});

test("a device pane's terminal gets its CLI's environment, with the display scale when one was worked out", () => {
  const env = { TERM: "xterm-kitty" };
  const scaled = open(document("d", "From D"), "/dev/ttys904", process.pid, { env, displayScale: 2 });
  const unscaled = open(document("e", "From E"), "/dev/ttys905", process.pid, { env });
  assert.deepEqual(scaled.terminal.sessionEnv, { TERM: "xterm-kitty", PIXEL_DISPLAY_SCALE: "2" });
  assert.deepEqual(unscaled.terminal.sessionEnv, { TERM: "xterm-kitty" });
  scaled.pane.stop();
  unscaled.pane.stop();
});

test("the process colour scheme follows the pane that reported last, and falls back when it is gone", async () => {
  const light = { background: [255, 255, 255, 255] };
  const dark = { background: [0, 0, 0, 255] };
  const c = open(document("c", "From C"), "/dev/ttys903", process.pid);
  c.terminal.changeColors(light);
  assert.equal(nativeTheme.themeSource, "light");
  b.terminal.changeColors(dark);
  assert.equal(nativeTheme.themeSource, "dark");
  c.terminal.changeColors(light);
  assert.equal(nativeTheme.themeSource, "light");
  c.pane.stop();
  assert.equal(nativeTheme.themeSource, "dark");
  b.pane.stop();
  await settle();
});
