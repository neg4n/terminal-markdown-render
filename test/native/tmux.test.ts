import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { spawn } from '@lydell/node-pty';
import { expect, onTestFinished, test } from 'vitest';

import { CELL, CellGrid, DEFAULT_SETUP, Terminal } from '../e2e/support/terminal.ts';
import type { Connection, Frame } from '../e2e/support/terminal.ts';
import { binary, document, environment, sleep, start, tempDir, within } from './harness.ts';

// Inside tmux the app draws with Kitty's Unicode placeholders: graphics go through tmux's passthrough to the terminal
// outside, the image is transmitted with a virtual placement the size of the pane, and a grid of U+10EEEE cells,
// written once per pane size, shows it. Later frames only send the image again under the same id.

const size = ({ width, height }: Frame) => ({ width, height });
const pane = (cols: number, rows: number) => ({ width: cols * CELL.width, height: rows * CELL.height });
const brightness = (frame: Frame) => {
  const [r, g, b] = frame.pixel(4, 4);
  return (r + g + b) / 3;
};

// The first cell of a grid: the placeholder with the diacritics for row 0 and column 0, as the app's bytes hold it.
const GRID_START = Buffer.from('\u{10EEEE}\u0305\u0305', 'utf8').toString('latin1');
const grids = (output: string) => output.split(GRID_START).length - 1;
// A graphics command not inside the passthrough, where every ESC is doubled.
const unwrapped = (output: string) => (output.match(/(?<!\x1b)\x1b_G/g) ?? []).length;
// The image ids and placement sizes of the transmissions.
const transmissions = (output: string) =>
  [...output.matchAll(/\x1b\x1b_G([^;\x1b]*a=T[^;\x1b]*)/g)].map(([, keys = '']) => {
    const key = (name: string) => new RegExp(`(?:^|,)${name}=([^,]*)`).exec(keys)?.[1];
    return { id: key('i'), virtual: key('U'), cols: key('c'), rows: key('r') };
  });

test('inside tmux the page shows through placeholder cells, with every graphics command passed through', async () => {
  const app = start(document('notes.md', '# Notes\n\nSome text.\n'), { tmux: true, size: { cols: 100, rows: 40 } });
  const frame = await app.settle();

  expect(size(frame)).toEqual(pane(100, 40));
  expect(brightness(frame)).toBeLessThan(50);
  const output = app.output();
  expect(unwrapped(output)).toBe(0);
  expect(grids(output)).toBe(1);
  const sent = transmissions(output);
  expect(sent.length).toBeGreaterThan(0);
  expect(new Set(sent.map(({ id }) => id)).size).toBe(1);
  expect(sent.every(({ virtual, cols, rows }) => virtual === '1' && cols === '100' && rows === '40')).toBe(true);
});

test('inside tmux a save sends the image again under the same id and leaves the cells', async () => {
  const file = document('notes.md', '# Before the save\n\nThe same text.\n');
  const app = start(file, { tmux: true });
  const before = await app.settle();
  const ids = new Set(transmissions(app.output()).map(({ id }) => id));

  fs.writeFileSync(file, '# AFTER THE SAVE, A LONGER HEADING\n\nThe same text.\n');

  await app.waitForFrame((frame) => !frame.rgba.equals(before.rgba), 1000);
  expect(grids(app.output())).toBe(1);
  expect(new Set(transmissions(app.output()).map(({ id }) => id))).toEqual(ids);
});

test('inside tmux a resize writes the cells again at the new size', async () => {
  const app = start(document('notes.md', '# Notes\n'), { tmux: true, size: { cols: 100, rows: 40 } });
  await app.settle();
  const before = app.terminal.frames;

  app.resize(60, 20);

  expect(size(await app.waitForFrame(() => app.terminal.frames > before, 3000))).toEqual(pane(60, 20));
  expect(grids(app.output())).toBe(2);
  const last = transmissions(app.output()).at(-1);
  expect([last?.cols, last?.rows]).toEqual(['60', '20']);
});

test('inside tmux q deletes the image through the passthrough before the reset', async () => {
  const app = start(document('notes.md', '# Notes\n'), { tmux: true });
  await app.settle();
  const id = transmissions(app.output())[0]?.id;
  const before = app.output().length;

  app.press('q');

  expect(await within(app.exited, 5000, 'an exit after q')).toBe(0);
  await expect
    .poll(() => app.output().slice(before).includes(`\x1bPtmux;\x1b\x1b_Ga=d,d=I,i=${id},q=2\x1b\x1b\\\x1b\\\x1b\\`), { timeout: 1000 })
    .toBe(true);
});

const hasTmux = spawnSync('tmux', ['-V']).status === 0;

// A real tmux between the app and the fake terminal: tmux takes the passthrough off and hands the graphics commands
// to the terminal outside, and keeps the placeholder cells as text, which `capture-pane` reads back.
// `media` as in `Connection`: with shared memory a frame is a few bytes, and the fake terminal shows none of it.
function realTmux(command: readonly string[], media?: Connection['media']) {
  const dir = tempDir();
  const socket = path.join(dir, 'tmux');
  const config = path.join(dir, 'tmux.conf');
  fs.writeFileSync(config, 'set -g allow-passthrough on\nset -g status off\n');
  const tmux = (...args: string[]) => {
    const { stdout, stderr } = spawnSync('tmux', ['-S', socket, ...args], { encoding: 'utf8' });
    expect(stderr, args.join(' ')).toBe('');
    return stdout;
  };

  const { cols, rows } = DEFAULT_SETUP;
  const raw: string[] = [];
  let code: number | undefined;
  const pty = spawn('tmux', ['-S', socket, '-f', config, 'new-session', '-s', 'tmdr', '-x', `${cols}`, '-y', `${rows}`, ...command], {
    cols,
    rows,
    cwd: dir,
    encoding: null,
    env: environment({ TERM: 'xterm-256color' }),
  });
  const terminal = new Terminal({
    setup: DEFAULT_SETUP,
    placeholders: !media,
    media,
    send: (bytes) => pty.write(Buffer.from(bytes, 'latin1')),
    exitCode: () => code,
  });
  pty.onData((chunk) => {
    raw.push(Buffer.from(chunk).toString('latin1'));
    terminal.receive(Buffer.from(chunk));
  });
  pty.onExit(({ exitCode }) => (code = exitCode));
  onTestFinished(() => {
    spawnSync('tmux', ['-S', socket, 'kill-server']);
    if (code === undefined) pty.kill('SIGKILL');
  });

  // tmux hands the transmission to the terminal outside without the passthrough around it.
  const transmitted = () => (raw.join('').match(/\x1b_G[^;\x1b]*a=T[^;\x1b]*U=1/g) ?? []).length;
  const transmission = async (count = 1) => {
    for (let waited = 0; transmitted() < count; waited += 50) {
      if (waited > 10_000 || code !== undefined) throw new Error(`no transmission came through tmux: ${JSON.stringify(raw.join('').slice(-400))}`);
      await sleep(50);
    }
    await sleep(500);
  };
  const ready = () => expect.poll(() => spawnSync('tmux', ['-S', socket, 'has-session']).status, { timeout: 5000 }).toBe(0);
  return { terminal, ready, tmux, transmitted, transmission };
}

test.skipIf(!hasTmux)('in a real tmux the cells it keeps show the page', async () => {
  const { terminal, tmux, transmission } = realTmux([binary(), document('notes.md', '# Notes\n\nSome text under a heading.\n')]);
  const { cols, rows } = DEFAULT_SETUP;
  await transmission();

  const captured = tmux('capture-pane', '-p', '-e', '-t', 'tmdr');
  const frame = terminal.fromCells(CellGrid.fromLines(captured, cols, rows));
  expect(frame && size(frame)).toEqual(pane(cols, rows));
  expect(brightness(frame!)).toBeLessThan(50);
  // The heading is ink on the dark page.
  let ink = 0;
  for (let y = 0; y < 200; y++) for (let x = 0; x < 400; x++) if ((frame!.pixel(x, y)[0] ?? 0) > 150) ink++;
  expect(ink).toBeGreaterThan(200);
});

test.skipIf(!hasTmux)('a split in a tmux window nobody looks at draws once somebody does', async () => {
  const { ready, tmux, transmitted, transmission } = realTmux(['sh'], ['shm']);
  await ready();
  tmux('new-window', '-d', `'${binary()}' '${document('notes.md', '# Notes\n')}' --split right; sleep 60`);
  const panes = () => tmux('list-panes', '-t', 'tmdr:1').trim().split('\n').length;
  await expect.poll(panes, { timeout: 2000 }).toBe(2);
  // Longer than a terminal without graphics is waited for.
  await sleep(3000);
  expect(panes()).toBe(2);
  expect(transmitted()).toBe(0);

  tmux('select-window', '-t', 'tmdr:1');

  await transmission();
  expect(panes()).toBe(2);
});

test.skipIf(!hasTmux)('a file saved while another tmux window is in front shows on the way back', async () => {
  const file = document('notes.md', '# Before\n');
  const { terminal, tmux, transmitted, transmission } = realTmux([binary(), file]);
  await transmission();
  const { cols, rows } = DEFAULT_SETUP;
  const shown = () => terminal.fromCells(CellGrid.fromLines(tmux('capture-pane', '-p', '-e', '-t', 'tmdr:0'), cols, rows))!.rgba;
  const before = shown();

  tmux('new-window', 'sleep 60');
  await sleep(300);
  fs.writeFileSync(file, '# AFTER THE SAVE, A LONGER HEADING\n');
  await sleep(1500);
  const sent = transmitted();
  expect(shown().equals(before)).toBe(true);
  tmux('select-window', '-t', 'tmdr:0');

  await transmission(sent + 1);
  // The image comes in many reads, which a check that decodes the screen holds up.
  await expect.poll(() => shown().equals(before), { interval: 700, timeout: 8000 }).toBe(false);
});

// tmux drops the pictures of a pane that something covers, although its window is on the screen.
test.skipIf(!hasTmux).each([
  { what: 'the pane beside it is zoomed', cover: ['resize-pane', '-Z', '-t', 'tmdr:0.1'], uncover: ['resize-pane', '-Z', '-t', 'tmdr:0.1'] },
  { what: 'its pane is in copy mode', cover: ['copy-mode', '-t', 'tmdr:0.0'], uncover: ['send-keys', '-t', 'tmdr:0.0', '-X', 'cancel'] },
])('a file saved while $what shows afterwards', async ({ cover, uncover }) => {
  const file = document('notes.md', '# Before\n');
  const { tmux, transmitted, transmission } = realTmux([binary(), file], ['shm']);
  await transmission();
  tmux('split-window', '-h', '-t', 'tmdr:0', 'sleep 60');
  await sleep(1500);

  tmux(...cover);
  await sleep(1500);
  fs.writeFileSync(file, '# AFTER THE SAVE, A LONGER HEADING\n');
  await sleep(1500);
  const sent = transmitted();
  tmux(...uncover);

  await transmission(sent + 1);
});

test.skipIf(!hasTmux)('a preview beside the pane with the keys types nothing into it', async () => {
  const file = document('notes.md', '# Before\n');
  const { ready, tmux, transmission } = realTmux(['cat'], ['shm']);
  await ready();
  tmux('split-window', '-h', `'${binary()}' '${file}'`);
  await transmission();
  tmux('select-pane', '-t', 'tmdr:0.0');

  for (let save = 0; save < 3; save++) {
    fs.appendFileSync(file, `\nLine ${save}\n`);
    await transmission(save + 2);
  }
  await sleep(1000);

  expect(tmux('capture-pane', '-p', '-t', 'tmdr:0.0').trim()).toBe('');
});
