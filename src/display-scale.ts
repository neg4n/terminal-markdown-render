import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { detect } from "@zenbu-labs/pixel/terminal";

import type { PaneRequest } from "./pane-link";

// On a Mac with displays of different scale factors pixel finds the terminal's window through the ancestors of its own
// process (terminal-window.js, which takes no pid). A host is detached and has no terminal among its ancestors, but
// the CLI has, so the same search runs from the CLI's pid and the pane gets the answer as its display scale.

export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Displays {
  scaleFactors(): readonly number[];
  scaleAt(bounds: Bounds): number;
}

export interface Lookup {
  readonly platform: NodeJS.Platform;
  run(file: string, args: readonly string[]): Promise<string>;
}

export const FRONTMOST_WINDOW = `
ObjC.import("CoreGraphics");
function run(pids) {
  const owners = pids.map(Number);
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0)));
  for (const window of windows) {
    if (window.kCGWindowLayer !== 0 || !owners.includes(window.kCGWindowOwnerPID)) continue;
    const b = window.kCGWindowBounds;
    return [b.X, b.Y, b.Width, b.Height].join(" ");
  }
  return "";
}
`;

const runFile = promisify(execFile);
const LOOKUP: Lookup = {
  platform: process.platform,
  run: async (file, args) => (await runFile(file, [...args], { encoding: "utf8" })).stdout,
};

// Null wherever pixel's own choice is used: pixel's condition in root.js, on macOS only.
export async function terminalDisplayScale(
  { env, cliPid }: PaneRequest,
  displays: Displays,
  { platform, run }: Lookup = LOOKUP,
): Promise<number | null> {
  if (platform !== "darwin" || env.PIXEL_EMBED || env.PIXEL_DISPLAY_SCALE) return null;
  try {
    if (detect({ ...env })?.reportsCssPixels || new Set(displays.scaleFactors()).size <= 1) return null;
    const owners = ancestors(await run("ps", ["-axo", "pid=,ppid="]), cliPid);
    const found = await run("osascript", ["-l", "JavaScript", "-e", FRONTMOST_WINDOW, ...owners.map(String)]);
    const window = boundsIn(found);
    return window === null ? null : displays.scaleAt(window);
  } catch {
    return null;
  }
}

function ancestors(table: string, pid: number): number[] {
  const parents = new Map<number, number>();
  for (const line of table.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (child && parent !== undefined) parents.set(child, parent);
  }
  const found: number[] = [];
  for (let at = parents.get(pid); at && at > 1 && !found.includes(at); at = parents.get(at)) found.push(at);
  return found;
}

function boundsIn(output: string): Bounds | null {
  const [x, y, width, height] = output.trim().split(" ").map(Number);
  if (x === undefined || y === undefined || width === undefined || height === undefined) return null;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
