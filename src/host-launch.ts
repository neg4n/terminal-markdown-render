import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { bootstrapScript, electronBinary, headlessSwitches, LAUNCH_ONLY, launcherLog } from "./pixel-launcher";
import type { HostAddress } from "./share";

export interface StartedHost {
  // Resolves when the started process exits, so a host that cannot start costs no waiting.
  readonly exited: Promise<void>;
}

export interface HostLaunch {
  readonly address: HostAddress;
  // dist/host.js
  readonly entry: string;
  readonly env: NodeJS.ProcessEnv;
}

// Detached into its own session, so no pane's hangup or ctrl+c reaches it; in the state directory, so it holds no
// pane's directory open.
export function startHost({ address, entry, env }: HostLaunch): StartedHost {
  const directory = path.dirname(address);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const log = launcherLog(env);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const stderr = fs.openSync(log, "a");
  try {
    const child = spawn(
      electronBinary(env),
      [bootstrapScript(), entry, address, ...headlessSwitches(process.platform, env)],
      { detached: true, cwd: directory, env: hostEnv(env), stdio: ["ignore", "ignore", stderr] },
    );
    child.unref();
    return {
      exited: new Promise((resolve) => {
        child.once("exit", () => resolve());
        child.once("error", () => resolve());
      }),
    };
  } finally {
    fs.closeSync(stderr);
  }
}

function hostEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !LAUNCH_ONLY.includes(name)));
}
