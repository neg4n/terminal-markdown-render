import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";

import { isAlive } from "../alive";
import { readLines } from "../json-lines";
import {
  bootstrapScript,
  crashLine,
  electronBinary,
  headlessSwitches,
  LAUNCH_ONLY,
  launcherLog,
  sandboxProblem,
} from "../pixel-launcher";
import { pixelDirectory, runtimeInstalled } from "../runtime";
import { stateDirectory } from "../sync";
import type { Position } from "../sync";
import { log } from "./log";
import { isFilePath } from "./wire";
import type { Place, TerminalSize } from "./wire";

// The app for one terminal that is a socket instead of a tty. pixel connects to PIXEL_TERMINAL_STREAM, and takes a
// new size in band, as a terminal reports it. The app starts without pixel's launcher, so it is the plugin's own child:
// it names its sync socket after its pid, and quits when the plugin is gone.

export interface PreviewSpec {
  readonly at: Place;
  readonly size: TerminalSize;
  readonly terminalEnv: Readonly<Record<string, string>>;
}

export type PreviewExit = { readonly kind: "quit" } | { readonly kind: "failed"; readonly message: string };

export interface PreviewEvents {
  // The app connected its terminal. Whoever takes this must read it to its end.
  terminal(stream: Duplex): void;
  // The app opened this file, by its real path, at this line.
  shown(place: Place): void;
  // The reader scrolled.
  scrolled(place: Place): void;
}

export interface RunningPreview {
  // Until the app has a file open, the newest line waits.
  scrollTo(line: number): void;
  // The size it has already makes it draw everything again.
  resize(size: TerminalSize): void;
  // SIGTERM, then SIGKILL. A later call can only change when the SIGKILL comes.
  stop(killAfterMs?: number): void;
  // Resolves when the process is gone, its terminal is read to the end and its files are removed.
  readonly exited: Promise<PreviewExit>;
}

// No event comes before this returns.
export type StartPreview = (spec: PreviewSpec, events: PreviewEvents) => RunningPreview;

const KILL_AFTER_MS = 3000;
// pixel takes two sizes that arrive together as one, and then it has nothing to do.
const REDRAW_AFTER_MS = 50;
const SYNC_RETRY_MS = 50;
const MAX_SYNC_LINE_BYTES = 64 * 1024;
// macOS allows 103 bytes, Linux 107.
const MAX_SOCKET_PATH_BYTES = 103;
const DIRECTORY = /^tmdr-rex-(\d+)-/;

export const startPixelPreview: StartPreview = (spec, events) => {
  try {
    const problem = startProblem(process.env);
    return problem === null ? launchPreview(spec, events, process.env) : failed(problem);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
};

function startProblem(env: NodeJS.ProcessEnv): string | null {
  if (!runtimeInstalled(pixelDirectory(), env)) {
    return "the Electron build that draws the preview is missing. Preview a file with terminal-markdown-render in a terminal once, which downloads it.";
  }
  return process.platform === "linux" ? sandboxProblem(env) : null;
}

function failed(message: string): RunningPreview {
  return { scrollTo() {}, resize() {}, stop() {}, exited: Promise.resolve({ kind: "failed", message }) };
}

export function launchPreview(
  { at, size: startSize, terminalEnv }: PreviewSpec,
  events: PreviewEvents,
  env: NodeJS.ProcessEnv,
): RunningPreview {
  const directory = makeDirectory();
  const address = path.join(directory, SOCKET);
  let size = startSize;
  let terminal: net.Socket | null = null;
  const server = net.createServer((socket) => {
    server.close();
    terminal = socket;
    socket.on("error", () => socket.destroy());
    if (!sameSize(size, startSize)) socket.write(sizeReport(size));
    events.terminal(socket);
  });
  server.on("error", (error) => log(`the terminal socket failed: ${error.message}`));

  const logFile = launcherLog(env);
  let child: ReturnType<typeof spawn>;
  try {
    // Listens before this returns, so the app finds the socket.
    server.listen(address);
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const stderr = fs.openSync(logFile, "a");
    try {
      child = spawn(
        electronBinary(env),
        [
          bootstrapScript(),
          path.join(__dirname, "..", "app.js"),
          at.file,
          `--user-data-dir=${path.join(directory, "profile")}`,
          ...headlessSwitches(process.platform, env),
        ],
        { stdio: ["ignore", "ignore", stderr], env: { ...inherited(env), ...streamVariables(address, startSize, terminalEnv) } },
      );
    } finally {
      fs.closeSync(stderr);
    }
  } catch (error) {
    server.close();
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }

  const sync = child.pid === undefined ? null : followApp({ pid: child.pid, at, env, events });
  let kill: NodeJS.Timeout | undefined;
  let redraw: NodeJS.Timeout | undefined;
  let stopping = false;

  async function finish(exit: PreviewExit): Promise<PreviewExit> {
    clearTimeout(kill);
    clearTimeout(redraw);
    sync?.close();
    server.close();
    if (terminal !== null && !terminal.closed) await new Promise((resolve) => terminal?.once("close", resolve));
    await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch((error: unknown) => {
      log(`could not remove ${directory}: ${String(error)}`);
    });
    return exit;
  }

  return {
    scrollTo: (line) => sync?.scrollTo(line),
    resize(next) {
      const same = sameSize(size, next);
      size = next;
      if (terminal === null || !terminal.writable) return;
      // pixel does nothing for the size it has, so it gets another one first.
      if (!same) return void terminal.write(sizeReport(next));
      terminal.write(sizeReport({ ...next, columns: next.columns > 1 ? next.columns - 1 : 2 }));
      clearTimeout(redraw);
      redraw = setTimeout(() => terminal?.write(sizeReport(size)), REDRAW_AFTER_MS);
    },
    stop(killAfterMs = KILL_AFTER_MS) {
      if (!stopping) child.kill("SIGTERM");
      stopping = true;
      clearTimeout(kill);
      kill = setTimeout(() => child.kill("SIGKILL"), killAfterMs);
      kill.unref();
    },
    exited: new Promise<PreviewExit>((resolve) => {
      child.once("exit", (code) =>
        resolve(code === 0 ? { kind: "quit" } : { kind: "failed", message: crashLine(code ?? 128, logFile).trimEnd() }),
      );
      child.on("error", (error) => resolve({ kind: "failed", message: `could not start Electron: ${error.message}` }));
    }).then(finish),
  };
}

function inherited(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !LAUNCH_ONLY.includes(name)));
}

function streamVariables(
  address: string,
  { columns, rows, cellWidth, cellHeight }: TerminalSize,
  terminalEnv: PreviewSpec["terminalEnv"],
): NodeJS.ProcessEnv {
  return {
    PIXEL_TERMINAL_STREAM: address,
    PIXEL_TERMINAL_SIZE: `${columns}x${rows},${columns * cellWidth}x${rows * cellHeight}`,
    // The feature lets pixel pass pictures in shared memory.
    PIXEL_TERMINAL_ENV: JSON.stringify({ ...terminalEnv, PIXEL_TERMINAL_FEATURES: "local-terminal" }),
  };
}

function sizeReport({ columns, rows, cellWidth, cellHeight }: TerminalSize): string {
  return `\x1b[48;${rows};${columns};${rows * cellHeight};${columns * cellWidth}t`;
}

function sameSize(a: TerminalSize, b: TerminalSize): boolean {
  return a.columns === b.columns && a.rows === b.rows && a.cellWidth === b.cellWidth && a.cellHeight === b.cellHeight;
}

interface FollowedApp {
  readonly pid: number;
  readonly at: Place;
  readonly env: NodeJS.ProcessEnv;
  readonly events: Pick<PreviewEvents, "shown" | "scrolled">;
}

interface AppSync {
  scrollTo(line: number): void;
  close(): void;
}

// The other end of src/sync.ts, as an editor is.
function followApp({ pid, at, env, events }: FollowedApp): AppSync {
  const address = path.join(stateDirectory(env), `${pid}.sock`);
  let connection: net.Socket | null = null;
  let retry: NodeJS.Timeout | undefined;
  let closed = false;
  let file: Place["file"] | null = null;
  // The line to send once this connection has said which file is open.
  let wanted: number | null = at.line > 1 ? at.line : null;
  let greeted = false;

  function connect(): void {
    greeted = false;
    const socket = net.createConnection(address);
    connection = socket;
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      greeted = false;
      if (!closed) retry = setTimeout(connect, SYNC_RETRY_MS);
    });
    readLines(socket, MAX_SYNC_LINE_BYTES, (line) => {
      const message = readSync(line);
      if (message !== null) heard(message);
    });
  }

  function heard(message: SyncMessage): void {
    // The app repeats its file to a connection that replaces a lost one.
    const repeated = !greeted && message.file === file;
    greeted = true;
    file = message.file;
    if (message.line !== null) return events.scrolled({ file, line: message.line });
    if (!repeated) events.shown({ file, line: wanted ?? 1 });
    if (wanted !== null) write({ file, line: wanted });
    wanted = null;
  }

  function write(position: Position): void {
    connection?.write(`${JSON.stringify(position)}\n`);
  }

  if (Buffer.byteLength(address) > MAX_SOCKET_PATH_BYTES) log(`no scroll sync: ${address} is too long for a socket`);
  else connect();

  return {
    scrollTo(line) {
      if (greeted && file !== null) write({ file, line });
      else wanted = line;
    },
    close() {
      closed = true;
      clearTimeout(retry);
      connection?.destroy();
    },
  };
}

interface SyncMessage {
  readonly file: Place["file"];
  // null when the app opened the file.
  readonly line: number | null;
}

function readSync(line: string): SyncMessage | null {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof message !== "object" || message === null || !("file" in message) || !isFilePath(message.file)) return null;
  if (!("line" in message)) return { file: message.file, line: null };
  const { line: top } = message;
  return typeof top === "number" && Number.isInteger(top) && top >= 1 ? { file: message.file, line: top } : null;
}

const SOCKET = "tty.sock";

function makeDirectory(): string {
  const name = `tmdr-rex-${process.pid}-`;
  const fits = Buffer.byteLength(path.join(os.tmpdir(), `${name}XXXXXX`, SOCKET)) <= MAX_SOCKET_PATH_BYTES;
  // Mode 0700, by mkdtemp.
  return fs.mkdtempSync(path.join(fits ? os.tmpdir() : "/tmp", name));
}

// A plugin that was killed leaves its directories.
export function removeStaleDirectories(): void {
  for (const parent of new Set([os.tmpdir(), "/tmp"])) {
    for (const name of entries(parent)) {
      const pid = DIRECTORY.exec(name)?.[1];
      if (pid === undefined || isAlive(Number(pid))) continue;
      const directory = path.join(parent, name);
      try {
        if (isPrivate(fs.lstatSync(directory))) fs.rmSync(directory, { recursive: true, force: true });
      } catch {}
    }
  }
}

// As mkdtemp makes it. In a directory that others can write to, they could swap an entry for a link to this user's files
// while Node 22 deletes, and it would delete those.
function isPrivate(stats: fs.Stats): boolean {
  return stats.isDirectory() && stats.uid === process.getuid?.() && (stats.mode & 0o077) === 0;
}

function entries(directory: string): string[] {
  try {
    return fs.readdirSync(directory);
  } catch {
    return [];
  }
}
