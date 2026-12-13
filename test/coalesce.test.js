const assert = require("node:assert/strict");
const { test } = require("node:test");

const { anyRequest, Coalesced, newest } = require("../dist/coalesce.js");

const later = () => new Promise((resolve) => setImmediate(resolve));

test("an idle runner starts a request before request() returns", () => {
  const ran = [];
  const runner = new Coalesced(async (line) => {
    ran.push(line);
  }, newest);
  runner.request(3);
  assert.deepEqual(ran, [3]);
});

test("requests made during a run are merged and run once, after it", async () => {
  const ran = [];
  const releases = [];
  const runner = new Coalesced(
    async (kind) => {
      ran.push(kind);
      await new Promise((release) => releases.push(release));
    },
    (waiting, next) => (waiting === "save" || next === "save" ? "save" : "follow-up"),
  );
  runner.request("follow-up");
  runner.request("follow-up");
  runner.request("save");
  runner.request("follow-up");
  assert.equal(runner.superseded, true);
  releases.shift()();
  await later();
  assert.deepEqual(ran, ["follow-up", "save"]);
  assert.equal(runner.superseded, false);
  releases.shift()();
  await later();
  assert.deepEqual(ran, ["follow-up", "save"]);
});

test("a run is superseded only by a waiting request that the merge prefers to it", async () => {
  const releases = [];
  const runner = new Coalesced(
    () => new Promise((release) => releases.push(release)),
    (waiting, next) => (waiting === "save" || next === "save" ? "save" : "follow-up"),
  );
  assert.equal(runner.superseded, false);
  runner.request("follow-up");
  assert.equal(runner.superseded, false);
  runner.request("follow-up");
  assert.equal(runner.superseded, false);
  releases.shift()();
  await later();
  runner.request("save");
  assert.equal(runner.superseded, true);
  releases.shift()();
  await later();
  runner.request("follow-up");
  assert.equal(runner.superseded, false);
  releases.shift()();
  await later();
  releases.shift()();
});

test("the next round starts before the event loop turns", async () => {
  const ran = [];
  let release;
  const runner = new Coalesced(async () => {
    ran.push(ran.length);
    if (ran.length === 1) await new Promise((resolve) => (release = resolve));
  }, anyRequest);
  runner.request();
  runner.request();
  release();
  await new Promise((resolve) => queueMicrotask(resolve));
  for (let turn = 0; turn < 10 && ran.length < 2; turn++) await Promise.resolve();
  assert.deepEqual(ran, [0, 1]);
});

test("a request a run makes on its own runner waits and runs next", async () => {
  const ran = [];
  const runner = new Coalesced(async (line) => {
    ran.push(line);
    if (line === 1) runner.request(2);
  }, newest);
  runner.request(1);
  await later();
  assert.deepEqual(ran, [1, 2]);
});

test("forget drops the waiting request", async () => {
  const ran = [];
  let release;
  const runner = new Coalesced(async (line) => {
    ran.push(line);
    if (line === 1) await new Promise((resolve) => (release = resolve));
  }, newest);
  runner.request(1);
  runner.request(2);
  runner.forget();
  release();
  await later();
  assert.deepEqual(ran, [1]);
  runner.request(3);
  assert.deepEqual(ran, [1, 3]);
});
