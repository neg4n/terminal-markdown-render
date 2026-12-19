import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { test as base } from '@e2e-dev/electron';
import type { Electron } from '@e2e-dev/electron';

import { DEFAULT_SETUP, Terminal } from './terminal.ts';
import type { TerminalSetup } from './terminal.ts';

export { expect } from 'e2e';

/** Documents in a temp directory of the test's own, and the preview of one of them in a fake terminal. */
export interface Preview {
  /** The directory the documents are in. */
  readonly dir: string;
  /** Writes a document and returns its path. */
  write(name: string, text: string): string;
  /** Deletes a document. */
  remove(name: string): void;
  /** Starts the app on a document, drawing into a new fake terminal. */
  open(name: string, setup?: Partial<TerminalSetup>): Promise<Terminal>;
}

export const test = base.extend<{ preview: Preview }>({
  preview: async ({ electron }, use) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmr-e2e-'));
    const servers: net.Server[] = [];
    await use({
      dir,
      write(name, text) {
        const file = path.join(dir, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
        return file;
      },
      remove: (name) => fs.rmSync(path.join(dir, name)),
      async open(name, setup = {}) {
        const { terminal, server, socket } = await listen(dir, { ...DEFAULT_SETUP, ...setup });
        servers.push(server);
        await electron.launch({ launchArguments: [path.join(dir, name)], env: streamEnv(dir, socket, terminal) });
        // The app's hidden windows for highlighting and diagrams can load before the page.
        await (await electron.window({ url: /^md:/ })).activate();
        return terminal;
      },
    });
    for (const server of servers) server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  },
});

async function listen(dir: string, setup: TerminalSetup) {
  const socket = path.join(dir, `terminal-${Date.now()}.sock`);
  const exitFile = `${socket}.exit`;
  let connection: net.Socket | undefined;
  const terminal = new Terminal(
    setup,
    (bytes) => connection?.write(bytes, 'latin1'),
    () => (fs.existsSync(exitFile) ? Number(fs.readFileSync(exitFile, 'utf8')) : undefined),
  );
  const server = net.createServer((accepted) => {
    connection = accepted;
    accepted.on('data', (chunk) => terminal.receive(chunk));
    accepted.on('error', () => {});
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return { terminal, server, socket };
}

function streamEnv(dir: string, socket: string, terminal: Terminal): Record<string, string> {
  return {
    PIXEL_TERMINAL_STREAM: socket,
    PIXEL_TERMINAL_SIZE: terminal.size,
    PIXEL_TERMINAL_ENV: JSON.stringify({ TERM: 'xterm-kitty', PIXEL_TERMINAL_FEATURES: 'local-terminal' }),
    TMR_E2E_EXIT_FILE: `${socket}.exit`,
    // Editor sync sockets and logs stay in the test's directory.
    XDG_STATE_HOME: path.join(dir, '.state'),
  };
}

export type { Electron, Terminal };
