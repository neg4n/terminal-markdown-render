const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { EventEmitter } = require("node:events");

const { forwardSignals } = require("../dist/signals.js");

// A child that reports each signal it gets and, when `ignores` is true, keeps running after SIGTERM and SIGHUP.
// Resolves once its handlers are in place.
async function startChild(ignores) {
  const script = `
    for (const signal of ["SIGTERM", "SIGHUP"]) {
      process.on(signal, () => {
        process.stdout.write(signal + "\\n");
        if (${!ignores}) process.exit(0);
      });
    }
    process.stdout.write("ready\\n");
    setInterval(() => {}, 1000);
  `;
  const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal, output })));
  while (!output.includes("ready\n")) await new Promise((resolve) => setTimeout(resolve, 10));
  return { child, exited };
}

function forward(child, graceMs) {
  const source = new EventEmitter();
  forwardSignals({ child, signals: ["SIGTERM", "SIGHUP", "SIGINT"], source, graceMs });
  return (signal) => source.emit(signal, signal);
}

test("a child that ignores a forwarded signal gets SIGKILL after the grace period", async () => {
  const { child, exited } = await startChild(true);
  const send = forward(child, 100);
  const sent = Date.now();
  send("SIGTERM");
  const { signal, output } = await exited;
  assert.equal(signal, "SIGKILL");
  assert.match(output, /SIGTERM/);
  assert.ok(Date.now() - sent >= 90, `killed after ${Date.now() - sent} ms`);
});

test("a second signal kills a child that ignores the first at once", async () => {
  const { child, exited } = await startChild(true);
  const send = forward(child, 60_000);
  send("SIGTERM");
  await new Promise((resolve) => setTimeout(resolve, 50));
  send("SIGHUP");
  const { signal, output } = await exited;
  assert.equal(signal, "SIGKILL");
  assert.match(output, /SIGTERM/);
});

test("a child that exits on the forwarded signal is not killed", async () => {
  const { child, exited } = await startChild(false);
  const killed = [];
  const kill = child.kill.bind(child);
  child.kill = (signal) => (killed.push(signal), kill(signal));
  const send = forward(child, 50);
  send("SIGHUP");
  const { code } = await exited;
  assert.equal(code, 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(killed, ["SIGHUP"]);
});
