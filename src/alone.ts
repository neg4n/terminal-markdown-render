import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { CLI_PID_ENV } from "./alive";
import {
  bootstrapScript,
  crashLine,
  electronBinary,
  headlessSwitches,
  launcherLog,
  machineProblemAfterSetup,
  ownTty,
  resetTerminal,
} from "./pixel-launcher";
import { forwardSignals } from "./signals";

const FORWARDED_SIGNALS: readonly NodeJS.Signals[] = ["SIGTERM", "SIGHUP", "SIGINT"];
const KILL_AFTER_MS = 3000;

// Shows a preview in an Electron of its own, in this process's terminal, and returns its exit code. Throws when it
// cannot start one.
export async function previewAlone(file: string): Promise<number> {
  const env = process.env;
  // pixel draws into a socket or a pane of another program when these are set, and then needs no terminal here.
  const streamed = Boolean(env.PIXEL_TERMINAL_STREAM);
  const ownsTerminal = !streamed && !env.PIXEL_EMBED;
  if (ownsTerminal && (!process.stdin.isTTY || !process.stdout.isTTY)) throw new Error("stdin and stdout must be a terminal");
  if (ownsTerminal && env.TERM === "dumb") throw new Error("this terminal cannot draw full screen apps (TERM=dumb)");
  const tty = streamed ? null : ownsTerminal ? (ownTty() ?? env.PIXEL_TTY) : (env.PIXEL_TTY ?? ownTty());
  if (!streamed && !tty) throw new Error("could not work out which tty this is");
  const problem = process.platform === "linux" ? machineProblemAfterSetup(env) : null;
  if (problem !== null) throw new Error(problem);

  // Chromium corrupts its disk caches when two processes share one profile, so each preview gets its own.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tmdr-profile-"));
  const log = launcherLog(env);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const stderr = fs.openSync(log, "a");
  let hungUp = false;
  process.once("SIGHUP", () => (hungUp = true));
  try {
    const child = spawn(
      electronBinary(env),
      // Chromium reads its switches anywhere on the command line; after the file, they leave process.argv[2] to app.js.
      [
        bootstrapScript(),
        path.join(__dirname, "app.js"),
        file,
        `--user-data-dir=${profile}`,
        ...headlessSwitches(process.platform, env),
      ],
      { stdio: [streamed ? "ignore" : "inherit", streamed ? "ignore" : "inherit", stderr], env: appEnv(env, tty) },
    );
    forwardSignals({ child, signals: FORWARDED_SIGNALS, source: process, graceMs: KILL_AFTER_MS });
    const { code, signal } = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", (error) => reject(new Error(`could not start Electron: ${error.message}`)));
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    if (hungUp) return code ?? 128;
    // Electron died without giving the terminal back.
    if (signal !== null && ownsTerminal && tty) resetTerminal(tty);
    if (code) process.stderr.write(crashLine(code, log));
    return code ?? 128;
  } finally {
    fs.closeSync(stderr);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

function appEnv(env: NodeJS.ProcessEnv, tty: string | null | undefined): NodeJS.ProcessEnv {
  const { ELECTRON_RUN_AS_NODE: _, ...rest } = env;
  return { ...rest, ...(tty && { PIXEL_TTY: tty }), [CLI_PID_ENV]: String(process.pid) };
}
