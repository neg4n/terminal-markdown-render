import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "vitest";

import * as launcher from "../../src/pixel-launcher";
import { FRONTMOST_WINDOW } from "../../src/display-scale";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// A shared host is started by hand, so what pixel's launcher does for an app it starts is copied here. These tests
// read pixel's own files and fail when a copied line is no longer there, so a pixel upgrade cannot leave a copy behind.

const PIXEL = path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
const ROOT = path.join(__dirname, "..", "..");
const source = (file) => fs.readFileSync(path.join(PIXEL, "dist", file), "utf8");
const bin = source("bin.js");

test("the terminal reset is pixel's", () => {
  const literal = /const TERMINAL_RESET = ([\s\S]+?);\nfunction resetTerminal/.exec(bin);
  assert.ok(literal, "bin.js no longer defines TERMINAL_RESET");
  assert.equal(launcher.TERMINAL_RESET, new Function(`return ${literal[1]}`)());
  assert.match(bin, /execFileSync\)\("stty", \["sane"\], \{ stdio: \[fd, "ignore", "ignore"\] \}\)/);
  assert.match(bin, /if \(signal && !streamed && !process\.env\.PIXEL_EMBED\)\s+resetTerminal\(tty\);/);
});

test("the crash line is pixel's, and pixel skips it after a hangup", () => {
  assert.ok(bin.includes("process.stderr.write(`pixel crashed (exit code ${code}). Full logs: ${log}\\n`);"));
  assert.equal(launcher.crashLine(3, "/x.log"), "pixel crashed (exit code 3). Full logs: /x.log\n");
  assert.match(bin, /if \(signal === "SIGHUP"\)\s+terminalClosed = true;/);
  assert.match(bin, /if \(terminalClosed\)\s+return resolve\(code \?\? 128\);/);
});

test("the Electron binary is pixel's, and PIXEL_ELECTRON_APP replaces it", () => {
  assert.ok(bin.includes("const override = process.env.PIXEL_ELECTRON_APP;"));
  assert.ok(bin.includes("return (0, app_executable_1.appExecutable)(override);"));
  assert.ok(bin.includes('const dist = node_path_1.default.resolve(__dirname, "..", "electron", "dist");'));
  assert.ok(bin.includes('? node_path_1.default.join(dist, "Electron.app", "Contents", "MacOS", "pixel")'));
  assert.ok(bin.includes(': node_path_1.default.join(dist, "pixel");'));
  const dist = path.join(PIXEL, "electron", "dist");
  const expected =
    process.platform === "darwin" ? path.join(dist, "Electron.app", "Contents", "MacOS", "pixel") : path.join(dist, "pixel");
  assert.equal(launcher.electronBinary({}), expected);
  assert.equal(launcher.electronBinary({ PIXEL_ELECTRON_APP: "/opt/electron/electron" }), "/opt/electron/electron");
});

test("Electron is started on pixel's bootstrap", () => {
  assert.ok(bin.includes('const bootstrap = node_path_1.default.join(__dirname, "bootstrap.js");'));
  assert.ok(bin.includes("(0, node_child_process_1.spawn)(electron, [bootstrap, entry, ...chromiumArgs, ...launchArgs]"));
  assert.equal(launcher.bootstrapScript(), path.join(PIXEL, "dist", "bootstrap.js"));
});

test("on Linux without a display Chromium gets pixel's headless switches", () => {
  assert.match(
    bin,
    /if \(process\.platform === "linux"\) \{[\s\S]*if \(!process\.env\.DISPLAY && !process\.env\.WAYLAND_DISPLAY\) \{\s+chromiumArgs\.push\("--ozone-platform=headless", "--screen-info=\{8192x8192\}"\);/,
  );
  assert.deepEqual(launcher.headlessSwitches("linux", {}), ["--ozone-platform=headless", "--screen-info={8192x8192}"]);
  assert.deepEqual(launcher.headlessSwitches("linux", { DISPLAY: ":0" }), []);
  assert.deepEqual(launcher.headlessSwitches("linux", { WAYLAND_DISPLAY: "wayland-0" }), []);
  assert.deepEqual(launcher.headlessSwitches("darwin", {}), []);
});

test("the Linux sandbox is checked with pixel's own function", () => {
  assert.ok(bin.includes("let sandboxError = (0, sandbox_1.linuxSandboxError)(electron);"));
  assert.equal(typeof require(path.join(PIXEL, "dist", "sandbox.js")).linuxSandboxError, "function");
});

test("the log file is the one pixel's launcher writes for this package", () => {
  assert.ok(bin.includes('const state = process.env.XDG_STATE_HOME ?? node_path_1.default.join(node_os_1.default.homedir(), ".local", "state");'));
  assert.ok(bin.includes('const dir = node_path_1.default.join(state, "pixel", "logs");'));
  assert.ok(bin.includes("return node_path_1.default.join(dir, `${node_path_1.default.basename(appDir)}.stderr.log`);"));
  assert.ok(bin.includes("const log = logFile(appDir(entry));"));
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

test("the terminal window is found the way pixel finds it, under pixel's condition", () => {
  const root = source("root.js");
  assert.ok(
    root.includes(
      "if (tty && !embed && !env.PIXEL_DISPLAY_SCALE && !terminal?.reportsCssPixels && new Set(scale_1.electronDisplays.scaleFactors()).size > 1) {",
    ),
  );
  assert.ok(root.includes("const ratio = bounds && !stopping ? scaler.located(bounds) : null;"));
  const scale = source("scale.js");
  assert.ok(scale.includes("scaleAt: (bounds) => electron_1.screen.getDisplayMatching(bounds).scaleFactor,"));
  assert.ok(scale.includes("const explicit = Number(env.PIXEL_DISPLAY_SCALE);"));
  const window = source("terminal-window.js");
  assert.ok(window.includes(`const FRONTMOST_WINDOW = \`${FRONTMOST_WINDOW}\`;`));
  assert.ok(window.includes('const ancestors = processAncestors((await run("ps", ["-axo", "pid=,ppid="])).stdout, process.pid);'));
  assert.ok(window.includes('await run("osascript", ["-l", "JavaScript", "-e", FRONTMOST_WINDOW, ...ancestors.map(String)]);'));
  assert.ok(window.includes("for (let at = parents.get(pid); at && at > 1 && !ancestors.includes(at); at = parents.get(at)) {"));
});
