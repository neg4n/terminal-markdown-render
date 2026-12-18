import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import tty from "node:tty";

import { exitCodeFor, STOP_SIGNALS } from "./close-reason";
import type { StopSignal } from "./close-reason";
import { privateDirectoryProblem, removeStuckHost, socketIdentity } from "./host-address";
import { startHost } from "./host-launch";
import type { StartedHost } from "./host-launch";
import { ANSWER_WITHIN_MS, isTtyPath, requestPane } from "./pane-link";
import type { RemotePane, TtyPath } from "./pane-link";
import { crashLine, launcherLog, resetTerminal, sandboxProblem } from "./pixel-launcher";
import { sharingAsked, sharingFor, thisBuild } from "./share";
import type { HostAddress } from "./share";

// Showing a preview through a shared host. Whatever this returns, the terminal is ready for what comes next:
// "closed" means the preview ran and ended, "alone" that the caller shows it with pixel's own launcher, as before
// sharing existed, on a cooked terminal on the main screen.

export type SharedOutcome =
  | { readonly kind: "closed"; readonly code: number }
  | { readonly kind: "alone"; readonly because: string };

export interface Signals {
  on(signal: NodeJS.Signals, listener: () => void): unknown;
  off(signal: NodeJS.Signals, listener: () => void): unknown;
}

export interface Showing {
  // absolute
  readonly file: string;
  readonly tty: TtyPath;
  readonly env: Readonly<Record<string, string>>;
  readonly pid: number;
  readonly signals: Signals;
}

export interface Means {
  start(): StartedHost;
  reset(tty: TtyPath): void;
  say(line: string): void;
  kill(pid: number, signal: NodeJS.Signals): void;
  // Named in pixel's crash line.
  readonly log: string;
  readonly startWithinMs: number;
  readonly answerWithinMs: number;
  readonly graceMs: number;
}

// As long as the alone path gives pixel before SIGKILL.
const GIVE_UP_AFTER_MS = 3000;
// A cold Electron start takes about a second.
const HOST_START_MS = 10_000;
const RETRY_EVERY_MS = 25;

export async function previewShared(file: string): Promise<SharedOutcome> {
  const env = process.env;
  const log = launcherLog(env);
  const alone = (because: string): SharedOutcome => {
    note(log, `running alone: ${because}`);
    return { kind: "alone", because };
  };
  // Without the opt-in a preview does exactly what it did before sharing existed, not even reading the build.
  if (!sharingAsked(env)) return { kind: "alone", because: "sharing is off" };
  try {
    const sharing = sharingFor({
      env,
      platform: process.platform,
      onTerminal: tty.isatty(0) && tty.isatty(1),
      build: thisBuild(),
      sandboxProblem: process.platform === "linux" ? sandboxProblem(env) : null,
    });
    if (sharing.kind === "off") return { kind: "alone", because: "sharing is off" };
    if (sharing.kind === "alone") return alone(sharing.because);
    const terminal = ownTty();
    if (terminal === null) return alone("could not work out which tty this is");
    const outcome = await showInSharedHost(
      { file, tty: terminal, env: definedIn(env), pid: process.pid, signals: process },
      sharing.address,
      {
        start: () => startHost({ address: sharing.address, entry: sharing.build.entry, env }),
        reset: resetTerminal,
        say: (line) => process.stderr.write(line),
        kill: (pid, signal) => process.kill(pid, signal),
        log,
        startWithinMs: HOST_START_MS,
        answerWithinMs: ANSWER_WITHIN_MS,
        graceMs: GIVE_UP_AFTER_MS,
      },
    );
    return outcome.kind === "alone" ? alone(outcome.because) : outcome;
  } catch (error) {
    return alone(error instanceof Error ? error.message : String(error));
  }
}

export async function showInSharedHost(showing: Showing, address: HostAddress, means: Means): Promise<SharedOutcome> {
  const problem = privateDirectoryProblem(path.dirname(address));
  if (problem !== null) return { kind: "alone", because: problem };
  const reached = await reachHost(address, means);
  if (reached.kind === "unreachable") return { kind: "alone", because: reached.because };
  return show(reached, address, showing, means);
}

interface Connected {
  kind: "connected";
  connection: net.Socket;
  // The socket file connected to, so that only that host is ever removed.
  socket: string | null;
}
type Reached = Connected | { kind: "unreachable"; because: string };
type Attempt = Reached | { kind: "absent" };

// Two CLIs that both find no host both start one; the host that loses the address exits and both connect to the other.
async function reachHost(address: HostAddress, { start, startWithinMs }: Means): Promise<Reached> {
  const first = await connect(address);
  if (first.kind !== "absent") return first;
  let started: StartedHost;
  try {
    started = start();
  } catch (error) {
    const because = error instanceof Error ? error.message : String(error);
    return { kind: "unreachable", because: `the host could not start: ${because}` };
  }
  let exited = false;
  void started.exited.then(() => (exited = true));
  const giveUpAt = Date.now() + startWithinMs;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_EVERY_MS));
    // Once more after the exit: the started host may have exited because another one took the address.
    const exitedBefore = exited;
    const attempt = await connect(address);
    if (attempt.kind !== "absent") return attempt;
    if (exitedBefore) return { kind: "unreachable", because: "the host it started exited without listening" };
    if (Date.now() >= giveUpAt) return { kind: "unreachable", because: `no host listened within ${startWithinMs} ms` };
  }
}

function connect(address: HostAddress): Promise<Attempt> {
  return new Promise((resolve) => {
    const connection = net.createConnection(address);
    const connected = (): void => {
      connection.off("error", failed);
      resolve({ kind: "connected", connection, socket: socketIdentity(address) });
    };
    const failed = (error: NodeJS.ErrnoException): void => {
      connection.off("connect", connected);
      connection.destroy();
      if (error.code === "ENOENT" || error.code === "ECONNREFUSED") resolve({ kind: "absent" });
      else resolve({ kind: "unreachable", because: `connecting to the host failed: ${error.message}` });
    };
    connection.once("connect", connected);
    connection.once("error", failed);
  });
}

function show(
  { connection, socket }: Connected,
  address: HostAddress,
  { file, tty, env, pid, signals }: Showing,
  means: Means,
): Promise<SharedOutcome> {
  return new Promise((resolve) => {
    let pane: RemotePane | null = null;
    let resizedEarly = false;
    let stopping: StopSignal | null = null;
    let grace: NodeJS.Timeout | undefined;
    let settled = false;

    const resized = (): void => {
      if (pane) pane.resized();
      else resizedEarly = true;
    };
    const stops = new Map(STOP_SIGNALS.map((signal) => [signal, () => stop(signal)]));
    signals.on("SIGWINCH", resized);
    for (const [signal, listener] of stops) signals.on(signal, listener);

    function stop(signal: StopSignal): void {
      if (stopping !== null) return giveUp(stopping);
      stopping = signal;
      pane?.close(signal);
      grace = setTimeout(() => {
        removeStuck();
        giveUp(signal);
      }, means.graceMs);
    }

    // Its other CLIs find it gone and recover; one that started after this one no longer waits out a deadline.
    function removeStuck(): void {
      try {
        removeStuckHost({ address, connectedTo: socket, kill: means.kill });
      } catch (error) {
        note(means.log, `removing a stuck host failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    function giveUp(signal: StopSignal): void {
      resetThen({ kind: "closed", code: exitCodeFor({ kind: "signal", signal }) });
    }

    // Once a signal asked the preview to stop, it stops whatever else happens; otherwise it runs alone.
    function ended(because: string): SharedOutcome {
      return stopping === null
        ? { kind: "alone", because }
        : { kind: "closed", code: exitCodeFor({ kind: "signal", signal: stopping }) };
    }

    // A terminal pixel was drawing into is put back in order, unless it hung up and there is none to put back.
    function resetThen(outcome: SharedOutcome): void {
      if (!settled && stopping !== "SIGHUP") means.reset(tty);
      finish(outcome);
    }

    function finish(outcome: SharedOutcome): void {
      if (settled) return;
      settled = true;
      clearTimeout(grace);
      signals.off("SIGWINCH", resized);
      for (const [signal, listener] of stops) signals.off(signal, listener);
      connection.destroy();
      resolve(outcome);
    }

    const patience = { answerWithinMs: means.answerWithinMs };
    void requestPane(connection, { file, tty, env, cliPid: pid }, patience).then((answer) => {
      if (settled) return;
      switch (answer.kind) {
        case "refused":
          return finish(ended(`the host refused the preview: ${answer.because}`));
        case "lost":
          return resetThen(ended("the host went away before it answered"));
        case "stuck":
          removeStuck();
          return resetThen(ended("the host did not answer in time"));
        case "opened":
          pane = answer.pane;
          if (stopping !== null) pane.close(stopping);
          else if (resizedEarly) pane.resized();
          void pane.ended.then((ending) => {
            switch (ending.kind) {
              case "closed":
                if (!settled && ending.code !== 0 && stopping !== "SIGHUP") {
                  means.say(crashLine(ending.code, means.log));
                }
                return finish({ kind: "closed", code: ending.code });
              case "moved":
                return finish(ended("the host gave the preview back"));
              case "lost":
                return resetThen(ended("the host went away"));
            }
          });
      }
    });
  });
}

function ownTty(): TtyPath | null {
  try {
    const found = execFileSync("tty", { stdio: ["inherit", "pipe", "ignore"], encoding: "utf8" }).trim();
    return isTtyPath(found) ? found : null;
  } catch {
    return null;
  }
}

function definedIn(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function note(log: string, line: string): void {
  try {
    fs.mkdirSync(path.dirname(log), { recursive: true });
    fs.appendFileSync(log, `terminal-markdown-render: ${line}\n`);
  } catch {}
}
