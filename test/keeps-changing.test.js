const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { pane, userData } = require("./fake-electron");
const { startApp, until, wait } = require("./pane-page");

const directory = path.join(userData, "docs");
fs.mkdirSync(directory);
const file = path.join(directory, "LOG.md");
fs.writeFileSync(
  file,
  "# Log\n\n" + Array.from({ length: 1000 }, (_, entry) => `Entry ${entry} with *some* text.\n\n`).join(""),
);
const app = startApp(file, { watch: true });

// Another process appends a line to the file every 3 milliseconds for `ms` milliseconds, as a log or a generated
// document is written; resolves with the number of lines once it exited.
function writeFor(ms) {
  const script = `
    const fs = require("node:fs");
    let count = 0;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started >= ${ms}) {
        clearInterval(timer);
        process.stdout.write(String(count));
        return;
      }
      count += 1;
      fs.appendFileSync(process.argv[1], "Appended " + count + ".\\n\\n");
    }, 3);`;
  const child = spawn(process.execPath, ["-e", script, file]);
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  return new Promise((resolve) => child.on("exit", () => resolve(Number(output))));
}

const lastShown = () => Number([...app.text().matchAll(/Appended (\d+)\./g)].at(-1)?.[1] ?? 0);

test("a file that keeps changing is shown while it is written, and ends on its final content", async () => {
  await app.show();
  await wait(100);
  const before = app.counts();
  const written = await writeFor(2000);
  const updates = app.patches() - before.patches + pane.reloads - before.reloads;
  assert.ok(updates >= 4, `${updates} updates while the file was written`);
  assert.ok(await until(() => lastShown() === written), `the page shows ${lastShown()} of ${written} lines`);
});
