const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { registered, userData, settle, withoutSyncServer } = require("./fake-electron");
const renderModule = require("../dist/render.js");

withoutSyncServer();
const file = path.join(userData, "README.md");
process.argv[2] = file;

function scriptedRenders(module) {
  let failNext = false;
  let held = null;
  let entered = 0;
  const waiting = [];
  const { createPageRenderer } = module;
  module.createPageRenderer = (options) => {
    const render = createPageRenderer(options);
    return async (...args) => {
      const fail = failNext;
      failNext = false;
      entered += 1;
      for (const wait of waiting.filter((w) => w.count <= entered)) {
        waiting.splice(waiting.indexOf(wait), 1);
        wait.resolve();
      }
      await held;
      const page = await render(...args);
      if (fail) throw new Error("render crashed");
      return page;
    };
  };
  return {
    failNext() {
      failNext = true;
    },
    // Resolves once `count` renders have started in total, since the file is checked on real timers first.
    count() {
      return entered;
    },
    started(count) {
      return count <= entered ? Promise.resolve() : new Promise((resolve) => waiting.push({ count, resolve }));
    },
    hold() {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = null;
        release();
      };
    },
  };
}

const renders = scriptedRenders(renderModule);
fs.writeFileSync(file, "# Empty\n");
require("../dist/app.js");
const url = "md://local" + pathToFileURL(file).pathname;

const documentWith = (letter) => `${letter.repeat(2000)}\n\n![self](README.md?1)\n`;

const answer = async (response) => ({ status: response.status, body: await response.text() });
const unstamped = (body) => body.replace(/<meta name="tmr\.generation" content="\d+">/, "");

test("a navigation and an image request for the same unchanged file both get the page", async () => {
  fs.writeFileSync(file, documentWith("a"));
  const release = renders.hold();
  const navigation = registered.handler(new Request(url)).then(answer);
  await settle();
  const image = registered.handler(new Request(url + "?1")).then(answer);
  await settle();
  release();
  const [shown, imaged] = await Promise.all([navigation, image]);
  assert.equal(shown.status, 200);
  assert.equal(imaged.status, 200);
  assert.ok(shown.body.includes("a".repeat(2000)));
  assert.notEqual(imaged.body, shown.body);
  assert.equal(unstamped(imaged.body), unstamped(shown.body));
});

test("a request for a changed file stops the render in flight and gets the new page", { timeout: 10_000 }, async () => {
  fs.writeFileSync(file, documentWith("b"));
  const release = renders.hold();
  const first = renders.count();
  const before = registered.handler(new Request(url)).then(answer);
  await renders.started(first + 1);
  fs.writeFileSync(file, documentWith("c"));
  const after = registered.handler(new Request(url)).then(answer);
  await renders.started(first + 2);
  await settle();
  release();
  assert.deepEqual(await before, { status: 503, body: "" });
  const { status, body } = await after;
  assert.equal(status, 200);
  assert.ok(body.includes("c".repeat(2000)));
});

test("a render that failed is not reused by the next request", async () => {
  fs.writeFileSync(file, documentWith("d"));
  renders.failNext();
  const failed = registered.handler(new Request(url)).then(answer);
  assert.equal((await failed).status, 500);
  const next = registered.handler(new Request(url)).then(answer);
  const { status, body } = await next;
  assert.equal(status, 200);
  assert.ok(body.includes("d".repeat(2000)));
});
