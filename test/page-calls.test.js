const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");
const { startApp, until } = require("./pane-page");

const file = path.join(userData, "README.md");
const PLAIN = "# Title\n\nOne paragraph.\n\n## Part\n\nAnother paragraph.\n";
fs.writeFileSync(file, PLAIN);
const app = startApp(file);

// Writes the file and lets the poll see it.
function write(content) {
  fs.writeFileSync(file, content);
  app.poll();
}

// The page answers the first script that `matches` with a promise that never settles.
function hangOnce(matches) {
  let hung = false;
  app.answer = (script) => {
    if (hung || !matches(script)) return undefined;
    hung = true;
    return new Promise(() => {});
  };
}

test("a patch the page never answers ends in a reload, and later saves still show", async () => {
  await app.show();
  hangOnce((script) => script.includes(".patch({"));
  const reloads = pane.reloads;
  write(PLAIN.replace("One", "First"));
  assert.ok(await until(() => pane.reloads === reloads + 1, 3000), "the hung patch ends in a reload");
  app.answer = null;
  await app.show();
  assert.deepEqual(await app.save(PLAIN.replace("One", "Second")), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Second paragraph/);
});

test("a top line read the page never answers still reloads, and later saves still show", async () => {
  await app.show();
  hangOnce((script) => script.endsWith(".topLine()"));
  const reloads = pane.reloads;
  // The first formula changes the page's shell, so the page reloads.
  write(`${PLAIN}\nA formula $x^2$.\n`);
  assert.ok(await until(() => pane.reloads === reloads + 1, 1500), "the reload goes on without the top line");
  app.answer = null;
  await app.show();
  assert.deepEqual(await app.save(`${PLAIN.replace("One", "Third")}\nA formula $x^2$.\n`), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Third paragraph/);
  fs.rmSync(file);
  const before = pane.reloads;
  app.poll();
  assert.ok(await until(() => pane.reloads === before + 1), "removing the file reloads");
  fs.writeFileSync(file, PLAIN);
});

test("an update that throws reloads the page, and later saves still show", async () => {
  await app.show();
  pane.loadingThrows = true;
  try {
    assert.deepEqual(await app.save(PLAIN.replace("One", "Sixth")), { reloads: 1, patches: 0 });
  } finally {
    pane.loadingThrows = false;
  }
  await app.show();
  assert.deepEqual(await app.save(PLAIN.replace("One", "Seventh")), { reloads: 0, patches: 1 });
  assert.match(app.text(), /Seventh paragraph/);
});

test("a page whose script calls throw at once reloads on a save", async () => {
  await app.show();
  pane.throws = true;
  try {
    assert.deepEqual(await app.save(PLAIN.replace("One", "Fourth")), { reloads: 1, patches: 1 });
  } finally {
    pane.throws = false;
  }
  await app.show();
  assert.deepEqual(await app.save(PLAIN.replace("One", "Fifth")), { reloads: 0, patches: 1 });
});
