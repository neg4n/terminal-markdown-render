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

const file = path.join(userData, "README.md");
fs.writeFileSync(file, "# Title\n\n" + Array.from({ length: 80 }, (_, index) => `Paragraph ${index}.\n\n`).join(""));
const app = startApp(file);

test.after(() => {
  for (const server of servers) server.close();
  fs.rmSync(state, { recursive: true, force: true });
});

// The lines of the scroll calls the app made in the page.
const scrolls = () =>
  pane.scripts.flatMap((script) => {
    const match = /\.scrollToLine\((\d+)\)/.exec(script);
    return match ? [Number(match[1])] : [];
  });

test("a scroll the page never answers does not stop the preview following the editor", async () => {
  await app.show();
  const socket = path.join(state, "terminal-markdown-render", `${process.pid}.sock`);
  assert.ok(await until(() => fs.existsSync(socket)));
  const editor = net.createConnection(socket);
  try {
    const send = (line) => editor.write(`${JSON.stringify({ file: fs.realpathSync(file), line })}\n`);
    let hung = false;
    app.answer = (script) => {
      if (hung || !script.includes(".scrollToLine(")) return undefined;
      hung = true;
      return new Promise(() => {});
    };
    send(20);
    assert.ok(await until(() => scrolls().includes(20)), "the first scroll is sent");
    app.answer = null;
    send(30);
    send(40);
    assert.ok(await until(() => scrolls().includes(40), 1500), "the newest line is scrolled to once the lost one gives up");
  } finally {
    editor.destroy();
  }
});
