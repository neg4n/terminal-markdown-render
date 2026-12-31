import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "vitest";

import * as launcher from "../../src/pixel-launcher";
import { downloadCommand, runtimeInstalled } from "../../src/runtime";

const require = createRequire(import.meta.url);

// The preview starts pixel's Electron itself, so some of what pixel does around it is copied here. These tests read
// pixel's own files and fail when a copied line is no longer there, so a pixel upgrade cannot leave a copy behind.

const PIXEL = path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
const ROOT = path.join(__dirname, "..", "..");
const source = (file) => fs.readFileSync(path.join(PIXEL, "dist", file), "utf8");
const bin = source("bin.js");

test("the terminal reset is pixel's", () => {
  const literal = /const TERMINAL_RESET = ([\s\S]+?);\nfunction resetTerminal/.exec(bin);
  assert.ok(literal, "bin.js no longer defines TERMINAL_RESET");
  assert.equal(launcher.TERMINAL_RESET, new Function(`return ${literal[1]}`)());
  assert.match(bin, /execFileSync\)\("stty", \["sane"\], \{ stdio: \[fd, "ignore", "ignore"\] \}\)/);
});

test("the crash line is pixel's", () => {
  assert.ok(bin.includes("process.stderr.write(`pixel crashed (exit code ${code}). Full logs: ${log}\\n`);"));
  assert.equal(launcher.crashLine(3, "/x.log"), "pixel crashed (exit code 3). Full logs: /x.log\n");
});

test("the Electron binary is pixel's, and PIXEL_ELECTRON_APP replaces it", () => {
  const browser = source("browser.js");
  assert.ok(
    browser.includes(
      'path_1.default.resolve(__dirname, "../electron/dist", process.platform === "darwin" ? "Electron.app/Contents/MacOS/pixel" : "pixel")',
    ),
  );
  const dist = path.join(PIXEL, "electron", "dist");
  const expected =
    process.platform === "darwin" ? path.join(dist, "Electron.app", "Contents", "MacOS", "pixel") : path.join(dist, "pixel");
  assert.equal(launcher.electronBinary({ XDG_CACHE_HOME: "/nowhere" }), expected);
  assert.equal(launcher.electronBinary({ PIXEL_ELECTRON_APP: "/opt/electron/electron" }), "/opt/electron/electron");
});

test("pixel's script downloads Electron to where the preview looks for it", () => {
  const command = downloadCommand(PIXEL);
  const script = /^node '(.+)' (\S+)$/.exec(command);
  assert.ok(script, command);
  assert.equal(script[2], `${process.platform}-${process.arch}`);
  const text = fs.readFileSync(script[1], "utf8");
  // A copy of the script and the package.json downloads to where the copy is.
  assert.ok(text.includes('const packageDir = path.resolve(import.meta.dirname, "..");'));
  assert.ok(text.includes('path.join(packageDir, "package.json")'));
  assert.doesNotMatch(text, /from "(?!node:)/);
  assert.ok(text.includes('const electronDir = path.join(packageDir, "electron");'));
  assert.ok(text.includes('const dest = path.join(electronDir, "dist");'));
  assert.ok(text.includes('const marker = path.join(dest, ".zenbu-electron-sha256");'));
  assert.equal(runtimeInstalled("/nowhere", { PIXEL_ELECTRON_APP: "/opt/electron/electron" }), true);
});

test("installing pixel downloads nothing", () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(PIXEL, "package.json"), "utf8"));
  for (const name of ["preinstall", "install", "postinstall"]) assert.equal(scripts?.[name], undefined, name);
});

test("web views run in the Electron process that imports pixel/electron", () => {
  assert.ok(source("electron/index.js").includes("provideBrowserHost)({ app: electron.app"));
  assert.match(source("web/client.js"), /if \(provider_1\.browserHost\)\s+return new provider_1\.browserHost\.PageHost\(/);
});

test("on Linux without a display Chromium gets pixel's headless switches", () => {
  assert.match(
    source("web/client.js"),
    /if \(process\.platform === "linux" && !process\.env\.DISPLAY && !process\.env\.WAYLAND_DISPLAY\)\s+args\.push\("--ozone-platform=headless", "--screen-info=\{8192x8192\}"\);/,
  );
  assert.deepEqual(launcher.headlessSwitches("linux", {}), ["--ozone-platform=headless", "--screen-info={8192x8192}"]);
  assert.deepEqual(launcher.headlessSwitches("linux", { DISPLAY: ":0" }), []);
  assert.deepEqual(launcher.headlessSwitches("linux", { WAYLAND_DISPLAY: "wayland-0" }), []);
  assert.deepEqual(launcher.headlessSwitches("darwin", {}), []);
});

test("an Electron that is not there is a problem with the machine", () => {
  assert.match(launcher.machineProblem({ PIXEL_ELECTRON_APP: "/nowhere/electron" }) ?? "", /\/nowhere\/electron/);
});

test("the log file is where pixel's launcher keeps an app's", () => {
  assert.ok(bin.includes('const state = process.env.XDG_STATE_HOME ?? node_path_1.default.join(node_os_1.default.homedir(), ".local", "state");'));
  assert.ok(bin.includes('const dir = node_path_1.default.join(state, "pixel", "logs");'));
  assert.ok(bin.includes("return node_path_1.default.join(dir, `${node_path_1.default.basename(appDir)}.stderr.log`);"));
  assert.equal(
    launcher.launcherLog({ XDG_STATE_HOME: "/state" }),
    path.join("/state", "pixel", "logs", `${path.basename(ROOT)}.stderr.log`),
  );
});

test("a host is started without the variables that describe one launch", () => {
  const launch = source("launch.js");
  const names = {
    RELAUNCH_FD_ENV: require(path.join(PIXEL, "dist", "relaunch.js")).RELAUNCH_FD_ENV,
    SCREEN_SOCKET_ENV: require(path.join(PIXEL, "dist", "screen.js")).SCREEN_SOCKET_ENV,
    RESUME_TOKEN_ENV: require(path.join(PIXEL, "dist", "resume.js")).RESUME_TOKEN_ENV,
    RESUME_LAUNCHER_ENV: require(path.join(PIXEL, "dist", "resume.js")).RESUME_LAUNCHER_ENV,
  };
  const keys = /const LAUNCH_KEYS = \[([^\]]+)\]/.exec(launch);
  assert.ok(keys, "launch.js no longer lists LAUNCH_KEYS");
  const listed = keys[1]
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean)
    .map((key) => (key.startsWith('"') ? JSON.parse(key) : names[key.split(".").pop()]));
  for (const name of listed) assert.ok(launcher.LAUNCH_ONLY.includes(name), `${name} reaches a host`);
  assert.ok(bin.includes("delete env.ELECTRON_RUN_AS_NODE;"));
  assert.ok(launcher.LAUNCH_ONLY.includes("ELECTRON_RUN_AS_NODE"));
  const stream = require(path.join(PIXEL, "dist", "terminal", "stream.js"));
  for (const name of [stream.STREAM_ENV, stream.STREAM_SIZE_ENV, stream.TERMINAL_ENV]) {
    assert.ok(launcher.LAUNCH_ONLY.includes(name), `${name} reaches a host`);
  }
});

test("a root for another process's terminal stops listening for its resizes", () => {
  assert.ok(source("root.js").includes('process.off("SIGWINCH", terminalResized);'));
});
