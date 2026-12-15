const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const { downloadCommand, missingRuntimeMessage, runtimeInstalled } = require("../dist/runtime.js");

function pixelDir(t, { downloaded }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmr-pixel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (downloaded) {
    fs.mkdirSync(path.join(dir, "electron", "dist"), { recursive: true });
    fs.writeFileSync(path.join(dir, "electron", "dist", ".zenbu-electron-sha256"), "x");
  }
  return dir;
}

test("pixel without its downloaded Electron build has no runtime", (t) => {
  assert.equal(runtimeInstalled(pixelDir(t, { downloaded: false }), {}), false);
  assert.equal(runtimeInstalled(pixelDir(t, { downloaded: true }), {}), true);
});

test("an Electron app named in PIXEL_ELECTRON_APP counts as the runtime", (t) => {
  assert.equal(runtimeInstalled(pixelDir(t, { downloaded: false }), { PIXEL_ELECTRON_APP: "/opt/pixel" }), true);
});

test("the message names the download script by its full path, ready to paste", () => {
  const message = missingRuntimeMessage("/home/a/.npm/_npx/123/node_modules/@zenbu-labs/pixel");
  assert.match(message, /npm 12 and pnpm skip install scripts/);
  assert.ok(message.includes("  node '/home/a/.npm/_npx/123/node_modules/@zenbu-labs/pixel/scripts/postinstall.mjs'\n"));
});

test("the command survives a path with spaces and quotes in a shell", (t) => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tmr-quote-")), "it's a dir");
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts", "postinstall.mjs"), 'console.log("ran")\n');
  const result = spawnSync("sh", ["-c", downloadCommand(dir)], { encoding: "utf8" });
  assert.equal(result.stdout, "ran\n");
});
