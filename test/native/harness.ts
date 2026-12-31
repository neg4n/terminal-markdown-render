import { spawn as spawnChild, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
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
  /** The app's terminal is a Unix socket, as in a Rex block. The app has no tty, and its own output goes to `errors`. */
  readonly socket?: boolean;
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
  /** Sends bytes that are no key and no mouse button, such as a focus report. */
  send(bytes: string): void;
  signal(name: NodeJS.Signals): void;
  /** The terminal stops reading what the app writes, until `resume`. */
  pause(): void;
  resume(): void;
  /** Closes the terminal's end of the socket, where the terminal is one. */
  hangUp(): void;
  /** CPU time the process has used, in milliseconds. */
  cpuMs(): number;
  /** The exit code, or minus the signal's number when a signal ended the process before it could exit. */
  readonly exited: Promise<number>;
  /** What the app wrote to its standard error, when its terminal is a socket. */
  errors(): string;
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
export function run(args: readonly string[], cwd: string = ROOT, env: Readonly<Record<string, string>> = {}) {
  const result = spawnSync(binary(), args, {
    cwd,
    env: environment(env),
    timeout: 10_000,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new Error(`tmdr ${args.join(' ')}: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout.toString('utf8'), stderr: result.stderr.toString('utf8') };
}

interface Program {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
}

/** What carries the bytes between the app and the fake terminal. */
interface Line {
  readonly pid: number;
  write(bytes: Buffer): void;
  onData(take: (bytes: Buffer) => void): void;
  /** Called with the exit code, or minus the signal's number. */
  onExit(take: (code: number) => void): void;
  pause(): void;
  resume(): void;
  hangUp?(): void;
  /** Where the size is no part of the line, the app learns it from the terminal's report. */
  resize?(cols: number, rows: number): void;
  errors?(): string;
}

function onPty({ command, args, cwd, env }: Program, { cols, rows }: Size): Line {
  const pty = spawn(command, [...args], { cols, rows, cwd, encoding: null, env });
  return {
    pid: pty.pid,
    write: (bytes) => pty.write(bytes),
    onData: (take) => void pty.onData((chunk) => take(Buffer.from(chunk))),
    onExit: (take) => void pty.onExit(({ exitCode, signal }) => take(signal ? -signal : exitCode)),
    pause: () => pty.pause(),
    resume: () => pty.resume(),
    resize: (cols, rows) => pty.resize(cols, rows),
  };
}

function onSocket({ command, args, cwd, env }: Program, { cols, rows }: Size): Line {
  const address = path.join(tempDir(), 't.sock');
  let take: (bytes: Buffer) => void = () => {};
  let app: net.Socket | undefined;
  let errors = '';
  const server = net.createServer((socket) => {
    app = socket;
    socket.on('data', (bytes) => take(bytes));
    socket.on('error', () => socket.destroy());
  });
  server.listen(address);
  onTestFinished(() => void server.close());
  const stream = {
    PIXEL_TERMINAL_STREAM: address,
    PIXEL_TERMINAL_SIZE: `${cols}x${rows},${cols * CELL.width}x${rows * CELL.height}`,
  };
  const child = spawnChild(command, args, { cwd, env: { ...env, ...stream }, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', (bytes: Buffer) => (errors += bytes.toString('utf8')));
  if (child.pid === undefined) throw new Error(`could not start ${command}`);
  return {
    pid: child.pid,
    write: (bytes) => void app?.write(bytes),
    onData: (handler) => (take = handler),
    onExit: (handler) =>
      void child.once('exit', (code, signal) => handler(signal ? -os.constants.signals[signal] : (code ?? 0))),
    pause: () => void app?.pause(),
    resume: () => void app?.resume(),
    hangUp: () => void app?.destroy(),
    errors: () => errors,
  };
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
  const program = {
    command,
    args: commandArgs,
    cwd: path.dirname(file),
    env: environment({ ...(options.tmux ? FAKE_TMUX : {}), ...options.env }),
  };
  const line = options.socket ? onSocket(program, setup) : onPty(program, setup);
  const write = (bytes: string) => {
    if (code === undefined) line.write(Buffer.from(bytes, 'latin1'));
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
    resize: (cols, rows) => line.resize?.(cols, rows),
    signal: (name) => process.kill(line.pid, name),
  });
  line.onData((bytes) => {
    chunks.push(bytes.toString('latin1'));
    terminal.receive(bytes);
  });
  const exited = new Promise<number>((resolve) => {
    line.onExit((ended) => {
      code = ended;
      resolve(code);
    });
  });
  onTestFinished(async () => {
    if (code === undefined) process.kill(line.pid, 'SIGKILL');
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
    pid: line.pid,
    click: (x, y) => write(mouse(35, x, y) + mouse(0, x, y) + mouse(0, x, y, 'm')),
    move: (x, y) => write(mouse(35, x, y)),
    wheel: (x, y, direction, ticks) => write(mouse(direction === 'up' ? 64 : 65, x, y).repeat(ticks)),
    exited,
    errors: () => line.errors?.() ?? '',
    output,
    waitForFrame,
    send: write,
    press: (key, mods = []) => terminal.press([...mods, key].join('+')),
    resize: (cols, rows) => terminal.resize(cols, rows),
    signal: (name) => terminal.signal(name),
    pause: () => line.pause(),
    resume: () => line.resume(),
    hangUp: () => line.hangUp?.(),
    cpuMs() {
      // Linux's ps counts whole seconds. The 14th and 15th fields are ticks of 10 ms, and the name before them has no space.
      if (process.platform === 'linux') {
        const fields = fs.readFileSync(`/proc/${line.pid}/stat`, 'utf8').split(' ');
        return (Number(fields[13]) + Number(fields[14])) * 10;
      }
      const [minutes = '0', seconds = '0'] = spawnSync('ps', ['-o', 'time=', '-p', String(line.pid)], { encoding: 'utf8' }).stdout.trim().split(':');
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
