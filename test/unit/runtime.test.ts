import { buildSync } from "esbuild";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";

import { electronHome, pixelProblem } from "../../src/runtime";

const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-runtime-")));
const runtime = path.join(directory, "runtime.js");
// The quote and the space are for the command that the message prints.
const pixel = path.join(directory, "it's a pixel");
const cache = path.join(directory, "cache");
const own = path.join(cache, "terminal-markdown-render", "electron-v9.9.9");
const markerIn = (home: string) => path.join(home, "electron", "dist", ".zenbu-electron-sha256");

beforeAll(() => {
  buildSync({
    entryPoints: [path.join(__dirname, "..", "..", "src", "runtime.ts")],
    external: ["@zenbu-labs/pixel"],
    outfile: runtime,
    bundle: true,
    platform: "node",
    format: "cjs",
  });
});
beforeEach(() => {
  fs.rmSync(pixel, { recursive: true, force: true });
  fs.rmSync(cache, { recursive: true, force: true });
  fs.mkdirSync(path.join(pixel, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(pixel, "electron"));
  fs.writeFileSync(path.join(pixel, "package.json"), '{ "config": { "electron": "9.9.9" } }');
});
afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));

// As pixel's script does, next to the folder it is in. It keeps its argument, to show that it got one.
const install = `
  const dist = new URL("../electron/dist/", import.meta.url);
  fs.mkdirSync(dist, { recursive: true });
  fs.writeFileSync(new URL(".zenbu-electron-sha256", dist), process.argv[2]);`;
const TARGET = `${process.platform}-${process.arch}`;

function script(body: string): void {
  fs.writeFileSync(path.join(pixel, "scripts", "download-engine.mjs"), `import fs from "node:fs";\n${body}`);
}

// In a process of its own, because the script writes to the process's stderr. It has no terminal.
function ensure(extra: NodeJS.ProcessEnv = {}) {
  const run = `process.stdout.write(String(require(${JSON.stringify(runtime)}).ensureRuntime(${JSON.stringify(pixel)})))`;
  const { PIXEL_ELECTRON_APP: _, ...inherited } = process.env;
  const env = { ...inherited, XDG_CACHE_HOME: cache, ...extra };
  const { stdout, stderr } = spawnSync(process.execPath, ["-e", run], { encoding: "utf8", env });
  return { ready: stdout, said: stderr };
}

const hasUnzip = spawnSync("unzip", ["-v"]).error === undefined;

describe.runIf(hasUnzip)("with unzip", () => {
  test("does not hand an empty XDG_CACHE_HOME to the script, which would write to the current directory", () => {
    script(`${install}\nconsole.log("cache:" + process.env.XDG_CACHE_HOME);`);
    expect(ensure({ XDG_CACHE_HOME: "" }).said).toContain("cache:undefined");
  });

  test("a missing Chromium is downloaded without a question, with one line and the script's own output", () => {
    script(`console.log("to stdout"); console.error("50 %");${install}`);

    const { ready, said } = ensure();

    assert.equal(ready, "true");
    expect(said).toMatch(/^terminal-markdown-render: Chromium draws .* Downloading it once, .*\nto stdout\n50 %\n$/);
    assert.equal(fs.readFileSync(markerIn(pixel), "utf8"), TARGET);
    assert.deepEqual(ensure(), { ready: "true", said: "" });
  });

  test.each([
    ["fails", `console.error("no network"); process.exit(1);`],
    ["ends without a result", ""],
  ])("a download that %s leaves the command to run", (_, body) => {
    script(body);

    const { ready, said } = ensure();

    assert.equal(ready, "false");
    const command = /^ {2}(node .+)$/m.exec(said)?.[1];
    assert.ok(command, said);
    // The command works as it is printed.
    script(install);
    assert.equal(spawnSync("/bin/sh", ["-c", command], { encoding: "utf8" }).stderr, "");
    assert.equal(fs.readFileSync(markerIn(pixel), "utf8"), TARGET);
  });

  test.skipIf(process.getuid?.() === 0)("where this user cannot write to pixel, the user's own cache has it", () => {
    script(install);
    const folder = path.join(pixel, "electron");
    fs.chmodSync(folder, 0o555);
    try {
      assert.equal(ensure().ready, "true");
      assert.equal(fs.readFileSync(markerIn(own), "utf8"), TARGET);
      assert.equal(electronHome(pixel, { XDG_CACHE_HOME: cache }), own);
      assert.deepEqual(ensure(), { ready: "true", said: "" });
    } finally {
      fs.chmodSync(folder, 0o755);
    }
  });
});

test("nothing is said or run when PIXEL_ELECTRON_APP names one", () => {
  script(`throw new Error("ran");`);
  assert.deepEqual(ensure({ PIXEL_ELECTRON_APP: "/opt/electron" }), { ready: "true", said: "" });
});

test("without unzip it says so, and downloads nothing", () => {
  script(`console.error("ran");`);
  const { ready, said } = ensure({ PATH: "/nowhere" });
  assert.equal(ready, "false");
  expect(said).toMatch(/^terminal-markdown-render: unzip is not installed\. .*\nInstall it .*\n$/);
});

test("pixel can draw where its package for the system is installed", () => {
  const manifest = (optionalDependencies: Record<string, string>) =>
    fs.writeFileSync(path.join(pixel, "package.json"), JSON.stringify({ optionalDependencies }));

  // No system that pixel has a package for: pnpm's NODE_PATH would find the one of this machine.
  manifest({ "@zenbu-labs/pixel-native-linux-s390x": "1.0.0" });
  expect(pixelProblem("win32", "x64", pixel)).toMatch(/cannot draw on this system yet \(win32-x64\)\.\nRun it inside WSL2/);
  expect(pixelProblem("freebsd", "x64", pixel)).toBe("tmdr cannot draw on this system yet (freebsd-x64).");
  expect(pixelProblem("linux", "s390x", pixel)).toMatch(/pixel-native-linux-s390x.* is not installed/);

  const native = path.join(pixel, "node_modules", "@zenbu-labs", "pixel-native-win32-x64");
  fs.mkdirSync(native, { recursive: true });
  fs.writeFileSync(path.join(native, "pixel.node"), "");
  assert.equal(pixelProblem("win32", "x64", pixel), null);
});
