import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// pixel's script writes this file with the patched Electron build that it downloaded and verified.
const MARKER = path.join("electron", "dist", ".zenbu-electron-sha256");
// pixel has no install script since 0.6: nothing is downloaded until this runs.
const SCRIPT = path.join("scripts", "download-engine.mjs");
// With a target, the script downloads the runtime alone. Without one it also looks for newer type definitions.
const TARGET = `${process.platform}-${process.arch}`;

export function pixelDirectory(): string {
  return path.dirname(require.resolve("@zenbu-labs/pixel/package.json"));
}

// Why pixel cannot draw here, or null. Without its package for this system pixel throws while it loads, so this comes
// first. It looks where pixel does, so a system works from the pixel release that has a package for it.
export function pixelProblem(platform: NodeJS.Platform, arch: string, pixelDir = pixelDirectory()): string | null {
  const name = `@zenbu-labs/pixel-native-${platform}-${arch}`;
  const manifest = path.join(pixelDir, "package.json");
  try {
    createRequire(manifest).resolve(`${name}/pixel.node`);
    return null;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "MODULE_NOT_FOUND")) throw error;
  }
  const { optionalDependencies = {} }: { optionalDependencies?: Record<string, string> } = JSON.parse(
    fs.readFileSync(manifest, "utf8"),
  );
  if (name in optionalDependencies) {
    return `${name}, which draws the preview, is not installed.\nIt is an optional dependency. Install terminal-markdown-render again with optional dependencies on.`;
  }
  const instead =
    platform === "win32" ? "\nRun it inside WSL2, in a terminal with the Kitty graphics protocol." : "";
  return `tmdr cannot draw on this system yet (${platform}-${arch}).${instead}`;
}

// The directory with electron/dist in it: pixel's own, or this user's where pixel's cannot be written, such as after
// sudo npm install -g. Null when neither has it.
export function electronHome(pixelDir: string, env: NodeJS.ProcessEnv): string | null {
  return [pixelDir, userHome(pixelDir, env)].find((home) => fs.existsSync(path.join(home, MARKER))) ?? null;
}

function userHome(pixelDir: string, env: NodeJS.ProcessEnv): string {
  const { config }: { config: { electron: string } } = JSON.parse(
    fs.readFileSync(path.join(pixelDir, "package.json"), "utf8"),
  );
  const cache = env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache");
  return path.join(cache, "terminal-markdown-render", `electron-v${config.electron}`);
}

export function runtimeInstalled(pixelDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.PIXEL_ELECTRON_APP) || electronHome(pixelDir, env) !== null;
}

// Where the download goes. pixel's script puts Electron next to its own folder and reads the version from the
// package.json there, so a copy of the two makes it use this user's directory.
function downloadHome(pixelDir: string, env: NodeJS.ProcessEnv): string {
  if (writable(path.join(pixelDir, "electron"))) return pixelDir;
  const home = userHome(pixelDir, env);
  fs.mkdirSync(path.join(home, path.dirname(SCRIPT)), { recursive: true });
  for (const file of ["package.json", SCRIPT]) fs.copyFileSync(path.join(pixelDir, file), path.join(home, file));
  return home;
}

function writable(directory: string): boolean {
  try {
    fs.accessSync(directory, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function downloadCommand(home: string): string {
  return `node ${shellQuote(path.join(home, SCRIPT))} ${TARGET}`;
}

// Returns true once the runtime is there. Downloads it when it is missing, also without a terminal: an agent runs this.
export function ensureRuntime(pixelDir = pixelDirectory(), env: NodeJS.ProcessEnv = process.env): boolean {
  if (runtimeInstalled(pixelDir, env)) return true;
  // pixel's script says it too, but after the download.
  if (spawnSync("unzip", ["-v"], { stdio: "ignore", env }).error) {
    say("unzip is not installed. It unpacks the Chromium that draws the preview.\nInstall it with your package manager, then run this again.");
    return false;
  }
  const home = downloadHome(pixelDir, env);
  say("Chromium draws the preview on this system and is not here yet. Downloading it once, about 125 MB.");
  // An empty XDG_CACHE_HOME means that it is not set, but pixel's script would then write to the current directory.
  const { XDG_CACHE_HOME, ...rest } = env;
  const { status } = spawnSync(process.execPath, [path.join(home, SCRIPT), TARGET], {
    stdio: ["ignore", 2, 2],
    env: XDG_CACHE_HOME ? env : rest,
  });
  if (status === 0 && runtimeInstalled(pixelDir, env)) return true;
  say(`the Chromium that draws the preview could not be downloaded. Run this again, or download it with:\n\n  ${downloadCommand(home)}\n`);
  return false;
}

function say(message: string): void {
  process.stderr.write(`terminal-markdown-render: ${message}\n`);
}
