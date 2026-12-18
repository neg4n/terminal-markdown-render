const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { test } = require("node:test");

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
const servers = [];
const createServer = net.createServer;
net.createServer = (...args) => {
  const server = createServer(...args);
  servers.push(server);
  return server;
};

const { pane, userData } = require("./fake-electron");
const { startApp, until, urlOf, wait } = require("./pane-page");

const a = path.join(userData, "a.md");
const b = path.join(userData, "b.md");
const paragraphs = Array.from({ length: 80 }, (_, index) => `Paragraph ${index}.\n\n`).join("");
fs.writeFileSync(a, `# A\n\n[To B](b.md)\n\n${paragraphs}## Part\n\nThe end of A.\n`);
fs.writeFileSync(b, "# B\n\nThis is B.\n");
const app = startApp(a);
const realA = fs.realpathSync(a);
const realB = fs.realpathSync(b);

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

const ctrl = { ctrl: true };
const topLineIs = (line) => (script) => (script.endsWith(".topLine()") ? line : undefined);
const scrolledTo = (line) => pane.scripts.filter((script) => script.endsWith(`.scrollToLine(${line})`)).length;

let editor;
test.before(async () => {
  await app.show(a);
  editor = await connect();
});
test.after(() => editor.client.destroy());

test("after ctrl+o the editors hear the line the pane returned to", async () => {
  const { messages } = editor;
  pane.follow(urlOf(b));
  await app.show(b);
  assert.ok(await until(() => messages.some((message) => message.file === realB)));
  messages.splice(0);

  app.answer = topLineIs(30);
  pane.key("o", ctrl);
  await app.show(a);
  assert.ok(await until(() => messages.length === 2));
  await wait(100);
  assert.deepEqual(messages.splice(0), [{ file: realA }, { file: realA, line: 30 }]);
});

test("an editor showing the file keeps its line when ctrl+o returns to it", async () => {
  const { client, messages } = editor;
  pane.key("i", ctrl);
  await app.show(b);
  assert.ok(await until(() => messages.some((message) => message.file === realB)));
  messages.splice(0);

  pane.key("o", ctrl);
  assert.ok(await until(() => messages.length > 0));
  client.write(`${JSON.stringify({ file: realA, line: 12 })}\n`);
  assert.ok(await until(() => scrolledTo(12) > 0), "the editor's line scrolls the page");
  const scrolled = scrolledTo(12);
  await app.show(a);
  assert.ok(await until(() => scrolledTo(12) > scrolled), "the loaded page goes to the editor's line");
  await wait(300);
  assert.deepEqual(messages.splice(0), [{ file: realA }]);
});

test("a step between #anchor entries tells the editors where the page landed", async () => {
  const { messages } = editor;
  app.answer = topLineIs(84);
  pane.follow(`${urlOf(a)}#part`);
  assert.ok(await until(() => messages.length > 0));
  assert.deepEqual(messages.splice(0), [{ file: realA, line: 84 }]);

  app.answer = topLineIs(1);
  pane.key("o", ctrl);
  assert.equal(pane.url, urlOf(a));
  assert.ok(await until(() => messages.length > 0));
  assert.deepEqual(messages.splice(0), [{ file: realA, line: 1 }]);
  app.answer = null;
});
