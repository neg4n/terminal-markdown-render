import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { test as base } from '@e2e-dev/electron';
import type { Electron } from '@e2e-dev/electron';
import { spawn } from '@lydell/node-pty';
import type { IPty } from '@lydell/node-pty';

import { DEFAULT_SETUP, Terminal } from './terminal.ts';
import type { TerminalSetup } from './terminal.ts';

export { expect } from 'e2e';
export type { Electron, Terminal };

const CLI = path.resolve(import.meta.dirname, '..', '..', '..', 'dist', 'bin.js');

/** Documents in a temp directory of the test's own. */
export interface Documents {
  readonly dir: string;
  /** Writes a document and returns its path. */
  write(name: string, text: string): string;
  /** Deletes a document. */
  remove(name: string): void;
}

/** The app started by e2e's Electron engine on a document, drawing into a fake terminal. */
export interface Preview extends Documents {
  open(name: string, setup?: Partial<TerminalSetup>): Promise<Terminal>;
}

/** The real command line in a pseudo-terminal the test reads, with shared previews turned on. */
export interface SharedPreviews extends Documents {
  /** Runs `terminal-markdown-render <name>` in a new terminal. */
  start(name: string, setup?: Partial<TerminalSetup>): Terminal;
  /** The pids of the shared host processes serving this test's previews. */
  hosts(): number[];
}

export const test = base.extend<{ preview: Preview; shared: SharedPreviews }>({
  preview: async ({ electron }, use) => {
    const documents = documentsIn(fs.mkdtempSync(path.join(os.tmpdir(), 'tmr-e2e-')));
    const servers: net.Server[] = [];
    await use({
      ...documents,
      async open(name, setup = {}) {
        const { terminal, server, env } = await listen(documents.dir, { ...DEFAULT_SETUP, ...setup });
        servers.push(server);
        await electron.launch({ launchArguments: [path.join(documents.dir, name)], env });
        // The app's hidden windows for highlighting and diagrams can load before the page.
        await (await electron.window({ url: /^md:/ })).activate();
        return terminal;
      },
    });
    for (const server of servers) server.close();
    fs.rmSync(documents.dir, { recursive: true, force: true });
  },

  shared: async ({}, use) => {
    // The host's socket path must fit in 103 bytes, which macOS's own temp directory leaves no room for.
    const documents = documentsIn(fs.mkdtempSync('/tmp/tmr-e2e-'));
    const state = path.join(documents.dir, '.state');
    const started: IPty[] = [];
    // A host is started as `<electron> <bootstrap> dist/host.js <socket in the state directory>`.
    const hosts = () =>
      execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
        .split('\n')
        .filter((line) => line.includes('host.js') && line.includes(state))
        .map((line) => Number.parseInt(line, 10));
    await use({
      ...documents,
      start(name, setup = {}) {
        const { terminal, pty } = inPty(path.join(documents.dir, name), state, { ...DEFAULT_SETUP, ...setup });
        started.push(pty);
        return terminal;
      },
      hosts,
    });
    for (const pty of started) pty.kill('SIGKILL');
    for (const pid of hosts()) process.kill(pid, 'SIGKILL');
    fs.rmSync(documents.dir, { recursive: true, force: true });
  },
});

function documentsIn(dir: string): Documents {
  return {
    dir,
    write(name, text) {
      const file = path.join(dir, name);
      fs.writeFileSync(file, text);
      return file;
    },
    remove: (name) => fs.rmSync(path.join(dir, name)),
  };
}

// pixel's terminal stream: the app connects to a unix socket and treats it as its terminal.
async function listen(dir: string, setup: TerminalSetup) {
  const socket = path.join(dir, `terminal-${Date.now()}.sock`);
  const exitFile = `${socket}.exit`;
  let connection: net.Socket | undefined;
  const terminal = new Terminal({
    setup,
    send: (bytes) => connection?.write(bytes, 'latin1'),
    exitCode: () => (fs.existsSync(exitFile) ? Number(fs.readFileSync(exitFile, 'utf8')) : undefined),
  });
  const server = net.createServer((accepted) => {
    connection = accepted;
    accepted.on('data', (chunk) => terminal.receive(chunk));
    accepted.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  const env = {
    PIXEL_TERMINAL_STREAM: socket,
    PIXEL_TERMINAL_SIZE: terminal.size,
    PIXEL_TERMINAL_ENV: JSON.stringify({ TERM: 'xterm-kitty', PIXEL_TERMINAL_FEATURES: 'local-terminal' }),
    // Two device pixels to a CSS pixel on every machine, so a page lays out the same on a Mac and a headless Linux.
    PIXEL_DISPLAY_SCALE: '2',
    // Read by main.cjs.
    TMR_E2E_EXIT_FILE: exitFile,
    // Editor sync sockets and logs stay in the test's directory.
    XDG_STATE_HOME: path.join(dir, '.state'),
  };
  return { terminal, server, env };
}

// A terminal device, which shared previews need: the host draws into the CLI's tty by its path.
function inPty(file: string, state: string, setup: TerminalSetup) {
  let code: number | undefined;
  const pty = spawn(process.execPath, [CLI, '--renderer', 'pixel', file], {
    cols: setup.cols,
    rows: setup.rows,
    cwd: path.dirname(file),
    encoding: null,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: os.homedir(),
      TMPDIR: os.tmpdir(),
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-kitty',
      XDG_STATE_HOME: state,
      TERMINAL_MARKDOWN_RENDER_SHARE: '1',
      ...(process.env.DISPLAY && { DISPLAY: process.env.DISPLAY }),
      ...(process.env.LD_LIBRARY_PATH && { LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }),
    },
  });
  const terminal = new Terminal({
    setup,
    send: (bytes) => pty.write(Buffer.from(bytes, 'latin1')),
    exitCode: () => code,
    resize: (cols, rows) => pty.resize(cols, rows),
    signal: (name) => process.kill(pty.pid, name),
  });
  pty.onData((chunk) => terminal.receive(Buffer.from(chunk)));
  pty.onExit(({ exitCode }) => (code = exitCode));
  return { terminal, pty };
}
