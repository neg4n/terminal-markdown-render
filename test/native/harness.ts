import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { spawn } from '@lydell/node-pty';
import { onTestFinished } from 'vitest';

import { CELL, DEFAULT_SETUP, Terminal } from '../e2e/support/terminal.ts';
import type { Background, Connection, Frame } from '../e2e/support/terminal.ts';

// The native binary in a pseudo-terminal that the fake terminal of the e2e tests reads and answers.

export const ROOT = path.resolve(import.meta.dirname, '..', '..');

export interface Size {
  readonly cols: number;
  readonly rows: number;
}

export type Modifier = 'ctrl' | 'alt' | 'shift';

export interface StartOptions {
  readonly terminal?: Background;
  readonly size?: Size;
  readonly env?: Readonly<Record<string, string>>;
  /** Arguments before the file. */
  readonly args?: readonly string[];
  /**
   * Runs the app as if inside tmux (TMUX and TMUX_PANE set), with the fake terminal playing the terminal outside it:
   * it takes graphics from tmux's passthrough and shows what the Unicode placeholder cells name.
   */
  readonly tmux?: boolean;
  /** Passed to the fake terminal: see `Connection` in test/e2e/support/terminal.ts. */
  readonly media?: Connection['media'];
  readonly hangsAfterFirstImage?: boolean;
  readonly answersColours?: boolean;
  readonly pauseInReplies?: number;
  /** Runs the app from a shell, which says `exit=<code>` once the app ended; `pid` is the shell's. */
  readonly fromShell?: boolean;
}

export interface App {
  readonly terminal: Terminal;
  readonly pid: number;
  press(key: string, mods?: readonly Modifier[]): void;
  /** Moves the pointer to a pixel of the frame and clicks there, as an SGR mouse reports it in cells. */
  click(x: number, y: number): void;
  /** Moves the pointer to a pixel of the frame with no button down. */
  move(x: number, y: number): void;
  /** Turns the wheel over a pixel of the frame, one report for each tick. */
  wheel(x: number, y: number, direction: 'up' | 'down', ticks: number): void;
  resize(cols: number, rows: number): void;
  signal(name: NodeJS.Signals): void;
  /** The terminal stops reading what the app writes, until `resume`. */
  pause(): void;
  resume(): void;
  /** CPU time the process has used, in milliseconds. */
  cpuMs(): number;
  /** The exit code, or minus the signal's number when a signal ended the process before it could exit. */
  readonly exited: Promise<number>;
  /** Everything the app wrote, image data included. */
  output(): string;
  /** The first frame, from the latest one on, that satisfies `predicate`. */
  waitForFrame(predicate?: (frame: Frame) => boolean, timeoutMs?: number): Promise<Frame>;
  /** The latest frame once no other followed it for a moment, so that what comes next answers what the test does. */
  settle(quietMs?: number): Promise<Frame>;
  /** Keeps every frame drawn from now on, until `stop`, which answers them in order. */
  record(): { stop(): Frame[] };
}

const FIRST_FRAME_MS = 8000;

// A tmux the app cannot reach: `tmux show-options` fails, which counts as passthrough allowed, as in pixel.
const FAKE_TMUX = { TMUX: '/tmp/tmdr-no-such-tmux,1,0', TMUX_PANE: '%1' };
const POLL_MS = 10;

export function binary(): string {
  const file = path.resolve(ROOT, process.env.TMDR_BIN || path.join('packages', 'tmdr-native', 'build', 'tmdr'));
  if (!fs.existsSync(file)) {
    throw new Error(`no tmdr binary at ${file}. Build it with \`pnpm build:native\`, or set TMDR_BIN to one.`);
  }
  return file;
}

/** A directory of the test's own, removed when it ends. Short, so that a socket path inside it fits 103 bytes. */
export function tempDir(): string {
  const dir = fs.realpathSync(fs.mkdtempSync('/tmp/tmdr-'));
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A document in a directory of its own. */
export function document(name: string, text: string): string {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, text);
  return file;
}

// Nothing of the surrounding terminal is passed on: with it, a binary that wrongly decides to open a pane would open
// one next to whoever runs the tests.
export function environment(extra: Readonly<Record<string, string>> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: os.homedir(),
    TMPDIR: os.tmpdir(),
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-kitty',
    XDG_STATE_HOME: path.join(tempDir(), 'state'),
    // Two device pixels to a CSS pixel on every machine, so a page lays out the same everywhere.
    PIXEL_DISPLAY_SCALE: '2',
    ...extra,
  };
}

/** Runs the binary with pipes rather than a terminal, for what it prints and exits with. */
export function run(args: readonly string[], cwd: string = ROOT) {
  const result = spawnSync(binary(), args, {
    cwd,
    env: environment(),
    timeout: 10_000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`tmdr ${args.join(' ')}: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
}

/** Starts the binary on a file in a terminal; the process is killed when the test ends. */
export function start(file: string, options: StartOptions = {}): App {
  const setup = { ...DEFAULT_SETUP, ...options.size, background: options.terminal ?? DEFAULT_SETUP.background };
  const chunks: string[] = [];
  let code: number | undefined;

  const args = [...(options.args ?? []), file];
  const [command, commandArgs] = options.fromShell
    ? ['/bin/sh', ['-c', '"$0" "$@"; echo "exit=$?"', binary(), ...args]]
    : [binary(), args];
  const pty = spawn(command, commandArgs, {
    cols: setup.cols,
    rows: setup.rows,
    cwd: path.dirname(file),
    encoding: null,
    env: environment({ ...(options.tmux ? FAKE_TMUX : {}), ...options.env }),
  });
  const write = (bytes: string) => {
    if (code === undefined) pty.write(Buffer.from(bytes, 'latin1'));
  };
  let recorders: Frame[][] = [];
  const terminal = new Terminal({
    setup,
    onFrame: (frame) => {
      for (const frames of recorders) frames.push(frame);
    },
    composes: true,
    placeholders: options.tmux === true,
    media: options.media,
    hangsAfterFirstImage: options.hangsAfterFirstImage,
    answersColours: options.answersColours,
    pauseInReplies: options.pauseInReplies,
    send: write,
    exitCode: () => code,
    resize: (cols, rows) => pty.resize(cols, rows),
    signal: (name) => process.kill(pty.pid, name),
  });
  pty.onData((chunk) => {
    const bytes = Buffer.from(chunk);
    chunks.push(bytes.toString('latin1'));
    terminal.receive(bytes);
  });
  const exited = new Promise<number>((resolve) => {
    pty.onExit(({ exitCode, signal }) => {
      code = signal ? -signal : exitCode;
      resolve(code);
    });
  });
  onTestFinished(async () => {
    if (code === undefined) pty.kill('SIGKILL');
    await within(exited, 2000, 'the process to die after SIGKILL');
  });

  const output = () => chunks.join('');

  // The fake terminal reports no pixel mouse, so a position goes out as the 1-based cell that holds the pixel.
  const mouse = (button: number, x: number, y: number, end: 'M' | 'm' = 'M') =>
    `\x1b[<${button};${Math.floor(x / CELL.width) + 1};${Math.floor(y / CELL.height) + 1}${end}`;

  // Why a wait failed: what the app drew and the last of what it said.
  const state = () => {
    const frame = terminal.frame();
    const drawn = frame ? `${terminal.frames} frames, the latest ${frame.width}x${frame.height}` : 'no frame';
    const ended = code === undefined ? 'still running' : `exited with ${code}`;
    return `${drawn}; ${ended}; output ends ${JSON.stringify(terminal.output().slice(-400))}`;
  };

  const waitForFrame = async (predicate: (frame: Frame) => boolean = () => true, timeoutMs = FIRST_FRAME_MS) => {
    const deadline = Date.now() + timeoutMs;
    let seen = 0;
    for (;;) {
      if (terminal.frames > seen) {
        seen = terminal.frames;
        const frame = terminal.frame();
        if (frame && predicate(frame)) return frame;
      }
      if (code !== undefined || Date.now() > deadline) {
        throw new Error(`no such frame within ${timeoutMs} ms: ${state()}`);
      }
      await sleep(POLL_MS);
    }
  };

  return {
    terminal,
    pid: pty.pid,
    click: (x, y) => write(mouse(35, x, y) + mouse(0, x, y) + mouse(0, x, y, 'm')),
    move: (x, y) => write(mouse(35, x, y)),
    wheel: (x, y, direction, ticks) => write(mouse(direction === 'up' ? 64 : 65, x, y).repeat(ticks)),
    exited,
    output,
    waitForFrame,
    press: (key, mods = []) => terminal.press([...mods, key].join('+')),
    resize: (cols, rows) => terminal.resize(cols, rows),
    signal: (name) => terminal.signal(name),
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    cpuMs() {
      // Linux's ps counts whole seconds. The 14th and 15th fields are ticks of 10 ms, and the name before them has no space.
      if (process.platform === 'linux') {
        const fields = fs.readFileSync(`/proc/${pty.pid}/stat`, 'utf8').split(' ');
        return (Number(fields[13]) + Number(fields[14])) * 10;
      }
      const [minutes = '0', seconds = '0'] = spawnSync('ps', ['-o', 'time=', '-p', String(pty.pid)], { encoding: 'utf8' }).stdout.trim().split(':');
      return (Number(minutes) * 60 + Number(seconds)) * 1000;
    },
    record() {
      const frames: Frame[] = [];
      recorders.push(frames);
      return {
        stop: () => {
          recorders = recorders.filter((r) => r !== frames);
          return frames;
        },
      };
    },
    async settle(quietMs = 300) {
      await waitForFrame();
      const deadline = Date.now() + FIRST_FRAME_MS;
      let frames = terminal.frames;
      let since = Date.now();
      while (Date.now() - since < quietMs) {
        if (Date.now() > deadline) throw new Error(`frames never stopped: ${state()}`);
        await sleep(POLL_MS);
        if (terminal.frames !== frames) {
          frames = terminal.frames;
          since = Date.now();
        }
      }
      return waitForFrame();
    },
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The promise's value, or an error that names what did not happen in time. */
export async function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`waited ${ms} ms for ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}
