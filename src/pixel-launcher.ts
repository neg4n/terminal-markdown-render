import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { appExecutable } from "@zenbu-labs/pixel/app-executable";

import { CLI_PID_ENV } from "./alive";
import { pixelDirectory } from "./runtime";

// What pixel's launcher (dist/bin.js, which exports none of it) does around an Electron it starts, copied for a host
// that is started without it. test/unit/pixel-launcher.test.ts fails when pixel's copy of any of these changes.

type PixelSandbox = typeof import("../node_modules/@zenbu-labs/pixel/dist/sandbox.js");

export const TERMINAL_RESET =
  "\x1b\\\x1b[?2026l\x1b_Ga=d,d=A,q=2\x1b\\\x1b[>4;0m\x1b[?2031l\x1b[?2033l\x1b[0m\x1b[0 q" +
  "\x1b[<u\x1b[?2048l\x1b[?2004l\x1b[?1004l\x1b[?1016l\x1b[?1006l\x1b[?1003l\x1b[?25h\x1b[?1049l";

// pixel takes these out of process.env on first use and applies them to every later root, so a host that inherited
// them would serve every pane with one terminal's launch. The stream variables and the CLI's pid describe one launch
// too.
export const LAUNCH_ONLY: readonly string[] = [
  "PIXEL_TTY",
  "PIXEL_EMBED",
  "PIXEL_RELAUNCH_FD",
  "PIXEL_SCREEN_SOCKET",
  "OSC7577_TOKEN",
  "PIXEL_RESUME_LAUNCHER",
  "PIXEL_TERMINAL_STREAM",
  "PIXEL_TERMINAL_SIZE",
  "PIXEL_TERMINAL_ENV",
  "ELECTRON_RUN_AS_NODE",
  CLI_PID_ENV,
];

export function electronBinary(env: NodeJS.ProcessEnv): string {
  const override = env.PIXEL_ELECTRON_APP;
  if (override) return appExecutable(override);
  const dist = path.join(pixelDirectory(), "electron", "dist");
  return process.platform === "darwin"
    ? path.join(dist, "Electron.app", "Contents", "MacOS", "pixel")
    : path.join(dist, "pixel");
}

export function bootstrapScript(): string {
  return path.join(pixelDirectory(), "dist", "bootstrap.js");
}

// Headless ozone reports a 1x1 screen unless told otherwise.
export function headlessSwitches(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  return platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY
    ? ["--ozone-platform=headless", "--screen-info={8192x8192}"]
    : [];
}

export function sandboxProblem(env: NodeJS.ProcessEnv): string | null {
  const sandbox: PixelSandbox = require(path.join(pixelDirectory(), "dist", "sandbox.js"));
  try {
    return sandbox.linuxSandboxError(electronBinary(env));
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

// The file pixel's launcher appends a preview's stderr to, named after this package's directory.
export function launcherLog(env: NodeJS.ProcessEnv): string {
  const state = env.XDG_STATE_HOME ?? path.join(os.homedir(), ".local", "state");
  return path.join(state, "pixel", "logs", `${path.basename(path.join(__dirname, ".."))}.stderr.log`);
}

export function crashLine(code: number, log: string): string {
  return `pixel crashed (exit code ${code}). Full logs: ${log}\n`;
}

export function resetTerminal(tty: string): void {
  let fd: number | null = null;
  try {
    fd = fs.openSync(tty, "w");
    fs.writeSync(fd, TERMINAL_RESET);
    execFileSync("stty", ["sane"], { stdio: [fd, "ignore", "ignore"] });
  } catch {}
  if (fd !== null) fs.closeSync(fd);
}
