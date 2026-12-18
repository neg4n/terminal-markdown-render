const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

// A short directory: a Unix socket path must stay under about 100 bytes.
const state = fs.mkdtempSync("/tmp/tmr-");
process.env.XDG_STATE_HOME = state;
const { startSync } = require("../dist/sync.js");

test.after(() => fs.rmSync(state, { recursive: true, force: true }));

test("a leftover socket of the given name is replaced, even while a process of that pid lives", async () => {
  const directory = path.join(state, "terminal-markdown-render");
  const socket = path.join(directory, `${process.ppid}.sock`);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(socket, "");
  const sync = startSync({ name: process.ppid, onConnect: (reply) => reply({ file: "/doc.md" }), onPosition: () => {} });
  try {
    const greeting = await new Promise((resolve, reject) => {
      const client = net.createConnection(socket);
      client.on("error", reject);
      client.on("data", (data) => {
        client.destroy();
        resolve(JSON.parse(String(data)));
      });
    });
    assert.deepEqual(greeting, { file: "/doc.md" });
  } finally {
    sync.close();
  }
  assert.equal(fs.existsSync(socket), false);
});
