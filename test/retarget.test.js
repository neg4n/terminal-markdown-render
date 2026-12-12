const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { test } = require("node:test");

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
// The app's sync server, closed after the tests so the process can exit.
const servers = [];
const createServer = net.createServer;
net.createServer = (...args) => {
  const server = createServer(...args);
  servers.push(server);
  return server;
};

const { pane, userData } = require("./fake-electron");
const { startApp, until } = require("./pane-page");

// The link and its two targets each in a folder of their own, so each target's folder needs a watcher.
function folder(name) {
  const directory = path.join(userData, name);
  fs.mkdirSync(directory);
  return directory;
}
const first = path.join(folder("first"), "a.md");
const second = path.join(folder("second"), "b.md");
const link = path.join(folder("link"), "current.md");
// The same headings and code-free text give both pages the same shell, so a retarget patches the page.
fs.writeFileSync(first, "# Doc\n\nThis is A.\n\nMore of A.\n");
fs.writeFileSync(second, "# Doc\n\nThis is B.\n\nMore of B.\n");
fs.symlinkSync(first, link);
const app = startApp(link, { watch: true });

test.after(() => {
  for (const server of servers) server.close();
  fs.rmSync(state, { recursive: true, force: true });
});

async function connect() {
  const socket = path.join(state, "terminal-markdown-render", `${process.pid}.sock`);
  await until(() => fs.existsSync(socket));
  const client = net.createConnection(socket);
  const messages = [];
  let received = "";
  client.on("data", (data) => {
    received += data;
    const lines = received.split("\n");
    received = lines.pop();
    messages.push(...lines.map((line) => JSON.parse(line)));
  });
  await until(() => messages.length > 0);
  return { client, messages };
}

const scrolls = () => pane.scripts.filter((script) => script.includes(".scrollToLine(")).length;

test("a symlink pointed at a file with the same shell is patched and followed as that file", async () => {
  await app.show(link);
  const { client, messages } = await connect();
  try {
    assert.deepEqual(messages.splice(0), [{ file: fs.realpathSync(first) }]);
    const before = app.counts();
    fs.unlinkSync(link);
    fs.symlinkSync(second, link);
    app.poll(link);
    assert.ok(await until(() => /This is B/.test(app.text())), "the page shows the new target");
    assert.deepEqual(app.counts(), { reloads: before.reloads, patches: before.patches + 1 });
    assert.ok(await until(() => messages.length > 0));
    await until(() => false, 50);
    assert.deepEqual(messages.splice(0), [{ file: fs.realpathSync(second) }]);

    const scrolled = scrolls();
    client.write(`${JSON.stringify({ file: fs.realpathSync(first), line: 3 })}\n`);
    await until(() => false, 100);
    assert.equal(scrolls(), scrolled, "a position in the old target scrolls nothing");
    client.write(`${JSON.stringify({ file: fs.realpathSync(second), line: 3 })}\n`);
    assert.ok(await until(() => scrolls() > scrolled), "a position in the new target scrolls");

    // Written in place, the new target changes in its own folder only; the poll stays off.
    fs.writeFileSync(second, "# Doc\n\nThis is B, saved.\n\nMore of B.\n");
    assert.ok(await until(() => /B, saved/.test(app.text())), "the new target's folder is watched");
  } finally {
    client.destroy();
  }
});

test("a symlink pointed elsewhere reloads at the reader's line, not at the line the editor gave the old target", async () => {
  const third = path.join(folder("third"), "c.md");
  // A formula changes the page's shell, so the retarget reloads.
  fs.writeFileSync(third, "# Doc\n\nThis is C, with $x^2$.\n");
  await app.show(link);
  const { client } = await connect();
  try {
    const target = fs.realpathSync(link);
    client.write(`${JSON.stringify({ file: target, line: 3 })}\n`);
    assert.ok(await until(() => pane.scripts.some((script) => script.endsWith(".scrollToLine(3)"))));
    app.answer = (script) => (script.endsWith(".topLine()") ? 7 : undefined);
    const before = pane.reloads;
    fs.unlinkSync(link);
    fs.symlinkSync(third, link);
    app.poll(link);
    assert.ok(await until(() => pane.reloads === before + 1), "the retarget reloads");
    app.answer = null;
    const scrolled = pane.scripts.length;
    await app.show(link);
    const lines = pane.scripts.slice(scrolled).flatMap((script) => /\.scrollToLine\((\d+)\)$/.exec(script)?.[1] ?? []);
    assert.deepEqual(lines, ["7"]);
  } finally {
    client.destroy();
  }
});
