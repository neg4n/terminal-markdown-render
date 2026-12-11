const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

const { isAlive, whenAnyExits, parsePid } = require("../dist/alive.js");

function sleeper() {
  return spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { stdio: "ignore" });
}

test("isAlive tells a running process from one that exited", async () => {
  assert.equal(isAlive(process.pid), true);
  const child = sleeper();
  assert.equal(isAlive(child.pid), true);
  child.kill("SIGKILL");
  await once(child, "exit");
  assert.equal(isAlive(child.pid), false);
});

test("whenAnyExits calls back once a watched process is gone, not before", async () => {
  const child = sleeper();
  let calls = 0;
  whenAnyExits([process.pid, child.pid], () => calls++, 20);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls, 0);
  child.kill("SIGKILL");
  await once(child, "exit");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(calls, 1);
});

test("parsePid accepts only positive integers", () => {
  assert.equal(parsePid("1234"), 1234);
  for (const raw of [undefined, "", "0", "-5", "12.5", "abc"]) assert.equal(parsePid(raw), null, String(raw));
});
