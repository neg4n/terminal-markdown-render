const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const { registered, userData, answerAll, holdCalls, settle } = require("./fake-electron");
const renderModule = require("../dist/render.js");

// A path the sync server cannot listen on, so the app leaves no socket behind and the test process can exit.
process.env.XDG_STATE_HOME = "/dev/null";
const file = path.join(userData, "README.md");
process.argv[2] = file;

// The next render the app starts fails after it has rendered, as a render can for a reason of its own.
let failNextRender = false;
const { createPageRenderer } = renderModule;
renderModule.createPageRenderer = (options) => {
  const render = createPageRenderer(options);
  return async (...args) => {
    const fail = failNextRender;
    failNextRender = false;
    const page = await render(...args);
    if (fail) throw new Error("render crashed");
    return page;
  };
};

fs.writeFileSync(file, "# Empty\n");
require("../dist/app.js");
const url = "md://local" + pathToFileURL(file).pathname;

// A document whose diagram makes its render wait for the hidden window, and which shows itself as an image. A render
// waits for a diagram however long it takes, where it would show code plain after a while.
const documentWith = (letter) => "```mermaid\n" + letter.repeat(2000) + "\n```\n\n![self](README.md?1)\n";
// The diagram of documentWith(letter), as the fake diagram window draws it.
const drawn = (letter) => Buffer.from(`<svg>${letter.repeat(2000)}</svg>`).toString("base64");

const answer = async (response) => ({ status: response.status, body: await response.text() });
// The page without the generation the app stamps in each answer.
const unstamped = (body) => body.replace(/<meta name="tmr\.generation" content="\d+">/, "");

test("a navigation and an image request for the same unchanged file both get the page", async () => {
  fs.writeFileSync(file, documentWith("a"));
  const releases = holdCalls();
  const navigation = registered.handler(new Request(url)).then(answer);
  await settle();
  const image = registered.handler(new Request(url + "?1")).then(answer);
  await answerAll(releases);
  const [shown, imaged] = await Promise.all([navigation, image]);
  assert.equal(shown.status, 200);
  assert.equal(imaged.status, 200);
  assert.ok(shown.body.includes(drawn("a")));
  assert.notEqual(imaged.body, shown.body);
  assert.equal(unstamped(imaged.body), unstamped(shown.body));
});

test("a request for a changed file stops the render in flight and gets the new page", async () => {
  fs.writeFileSync(file, documentWith("b"));
  const releases = holdCalls();
  const before = registered.handler(new Request(url)).then(answer);
  await settle();
  fs.writeFileSync(file, documentWith("c"));
  const after = registered.handler(new Request(url)).then(answer);
  await answerAll(releases);
  assert.deepEqual(await before, { status: 503, body: "" });
  const { status, body } = await after;
  assert.equal(status, 200);
  assert.ok(body.includes(drawn("c")));
});

test("a render that failed is not reused by the next request", async () => {
  fs.writeFileSync(file, documentWith("d"));
  const releases = holdCalls();
  failNextRender = true;
  const failed = registered.handler(new Request(url)).then(answer);
  await answerAll(releases);
  assert.equal((await failed).status, 500);
  const next = registered.handler(new Request(url)).then(answer);
  await answerAll(releases);
  const { status, body } = await next;
  assert.equal(status, 200);
  assert.ok(body.includes(drawn("d")));
});
