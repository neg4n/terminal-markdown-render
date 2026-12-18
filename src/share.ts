import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LAUNCH_ONLY } from "./pixel-launcher";
import { pixelDirectory } from "./runtime";
import { stateDirectory } from "./sync";

// Whether a preview may be shown by a shared host, and by which one. Two previews meet in one process only when
// everything that process fixes for all its pages is equal for both: the build, and the process-wide environment.
// A CLI of another build or environment computes another address, so the wire needs no versions.

export type HostAddress = string & { readonly __brand: "HostAddress" };

export interface Build {
  readonly version: string;
  // Real path and mtime of dist/host.js: a rebuild in place is another build.
  readonly entry: string;
  readonly entryMtimeMs: number;
  readonly pixelVersion: string;
}

export interface Situation {
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly onTerminal: boolean;
  readonly build: Build;
  // What pixel's linuxSandboxError says about the Electron binary, or null.
  readonly sandboxProblem: string | null;
}

export type Sharing =
  | { readonly kind: "shared"; readonly address: HostAddress; readonly build: Build }
  | { readonly kind: "alone"; readonly because: string }
  | { readonly kind: "off" };

export const SHARE_ENV = "TERMINAL_MARKDOWN_RENDER_SHARE";

// pixel's launcher acts on these for one launch; only it can.
export const LAUNCHER_ONLY: readonly string[] = ["PIXEL_EMBED", "PIXEL_TERMINAL_STREAM", "PIXEL_SCREEN_SOCKET"];

// What one Electron process does for every page in it depends on these, so their values are part of the address:
// the display server and login session, the application macOS holds responsible for file access, the home and XDG
// directories, the proxies, Chromium's locale and time zone, Node's options and certificates, the browser links open
// in, pixel's devtools default, and every PIXEL_ and ELECTRON_ variable.
const PROCESS_WIDE = new Set([
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_SESSION_ID",
  "XDG_RUNTIME_DIR",
  "TERM_PROGRAM",
  "__CFBundleIdentifier",
  "HOME",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  ...["http_proxy", "https_proxy", "no_proxy", "all_proxy"].flatMap((name) => [name, name.toUpperCase()]),
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "NODE_ENV",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "BROWSER",
]);
const PROCESS_WIDE_PREFIX = /^(PIXEL_|ELECTRON_)/;

// sun_path holds 104 bytes on macOS and 108 on Linux, with the terminating NUL.
const MAX_SOCKET_PATH_BYTES = 103;
const HOST_SOCKET = /^host-[0-9a-f]{12}\.sock$/;

export function sharingAsked(env: NodeJS.ProcessEnv): boolean {
  return env[SHARE_ENV] === "1";
}

export function sharingFor({ env, platform, onTerminal, build, sandboxProblem }: Situation): Sharing {
  if (!sharingAsked(env)) return { kind: "off" };
  const launcherOnly = LAUNCHER_ONLY.find((name) => env[name] !== undefined);
  if (launcherOnly) return { kind: "alone", because: `${launcherOnly} is set, which only pixel's launcher handles` };
  if (!onTerminal) return { kind: "alone", because: "stdin or stdout is not a terminal" };
  if (env.TERM === "dumb") return { kind: "alone", because: "TERM is dumb" };
  if (platform !== "darwin" && platform !== "linux") return { kind: "alone", because: `${platform} is not supported` };
  if (sandboxProblem !== null) return { kind: "alone", because: `Chromium's sandbox cannot start: ${sandboxProblem}` };
  const key = crypto
    .createHash("sha256")
    .update(JSON.stringify([build.version, build.entry, build.entryMtimeMs, build.pixelVersion, processWide(env)]))
    .digest("hex")
    .slice(0, 12);
  const socket = path.join(stateDirectory(env), `host-${key}.sock`);
  if (!isHostAddress(socket)) return { kind: "alone", because: `the socket path is too long: ${socket}` };
  return { kind: "shared", address: socket, build };
}

export function thisBuild(): Build {
  const entry = fs.realpathSync(path.join(__dirname, "host.js"));
  return {
    version: versionIn(path.join(__dirname, "..", "package.json")),
    entry,
    entryMtimeMs: fs.statSync(entry).mtimeMs,
    pixelVersion: versionIn(path.join(pixelDirectory(), "package.json")),
  };
}

function processWide(env: NodeJS.ProcessEnv): [string, string][] {
  return Object.entries(env)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .filter(([name]) => (PROCESS_WIDE.has(name) || PROCESS_WIDE_PREFIX.test(name)) && !LAUNCH_ONLY.includes(name))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function isHostAddress(socket: string): socket is HostAddress {
  return Buffer.byteLength(socket) <= MAX_SOCKET_PATH_BYTES && HOST_SOCKET.test(path.basename(socket));
}

function versionIn(manifest: string): string {
  const parsed: unknown = JSON.parse(fs.readFileSync(manifest, "utf8"));
  if (typeof parsed === "object" && parsed !== null && "version" in parsed && typeof parsed.version === "string") {
    return parsed.version;
  }
  throw new Error(`${manifest} has no version`);
}
