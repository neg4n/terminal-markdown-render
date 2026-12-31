import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { CELL } from '../e2e/support/terminal.ts';
import type { Frame } from '../e2e/support/terminal.ts';
import { connect } from './editor.ts';
import { binary, document, ROOT, run, sleep, start, tempDir, within } from './harness.ts';
import type { App } from './harness.ts';
import { inkBox } from './pixels.ts';

// The app of a Rex block: its terminal is a Unix socket, and its size comes at the start and then in reports.

const LONG = `# Notes\n\n${Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n')}\n`;

const uploads = (output: string): number => [...output.matchAll(/\x1b_G[^;\x1b]*a=[Tt]/g)].length;

test('draws at the size it was started with, then at each size it is told', async () => {
  const app = start(document('notes.md', LONG), { socket: true, size: { cols: 60, rows: 20 } });
  const first = await app.settle();
  expect([first.width, first.height]).toEqual([60 * CELL.width, 20 * CELL.height]);

  app.resize(90, 30);

  await app.waitForFrame((frame) => frame.width === 90 * CELL.width && frame.height === 30 * CELL.height);
});

test('draws everything again when it is told the size it has', async () => {
  const app = start(document('notes.md', LONG), { socket: true });
  const before = await app.settle();
  const sent = uploads(app.output());

  app.resize(100, 40);

  await expect.poll(() => uploads(app.output()), { timeout: 3000 }).toBeGreaterThan(sent);
  expect((await app.settle()).rgba.equals(before.rgba)).toBe(true);
});

test('the text of the page grows with the cells of the size it is told', async () => {
  const app = start(document('notes.md', '# Notes\n'), { socket: true, size: { cols: 100, rows: 40 } });
  const before = await app.settle();
  const height = (frame: Frame) => {
    const ink = inkBox(frame, { left: 0, right: frame.width - 1, top: 0, bottom: frame.height - 1 })!;
    return ink.bottom - ink.top;
  };

  // Fewer cells, twice as high: the pane keeps its pixels.
  app.send(`\x1b[48;20;50;${before.height};${before.width}t`);
  await app.waitForFrame((frame) => height(frame) > height(before) * 1.5, 3000);
  const after = await app.settle();

  expect([after.width, after.height]).toEqual([before.width, before.height]);
  expect(height(after) / height(before)).toBeCloseTo(2, 1);
});

test('ends when the socket closes', async () => {
  const app = start(document('notes.md', LONG), { socket: true });
  await app.settle();
  app.hangUp();
  expect(await within(app.exited, 3000, 'an exit after the socket closed')).toBe(0);
});

test('waits for a reader that is slow, and still ends when it is told to', async () => {
  const app = start(document('notes.md', LONG), { socket: true });
  await app.settle();
  app.pause();
  // Whole frames in the escape codes, far more than a socket holds.
  for (let cols = 99; cols > 90; cols--) {
    app.resize(cols, 40);
    await sleep(50);
  }
  await sleep(500);
  app.resume();
  await app.waitForFrame((frame) => frame.width === 91 * CELL.width);

  app.pause();
  app.resize(120, 40);
  await sleep(300);
  app.signal('SIGTERM');
  await within(app.exited, 5000, 'an exit while nobody reads');
});

test('says so when nobody listens on the socket', () => {
  const { status, stderr } = run([document('notes.md', LONG)], ROOT, { PIXEL_TERMINAL_STREAM: path.join(tempDir(), 'none') });
  expect(status).toBe(1);
  expect(stderr).toContain('cannot use the terminal: no such file or directory');
});

// A preview scrolls for what its own terminal and its sync socket say. Nothing else may reach it: not the input of the
// pane next to it, and not a scroll anywhere else on the machine.
test('only its own terminal and its sync socket scroll it', async () => {
  const file = document('notes.md', LONG);
  const open = async (): Promise<{ app: App; editor: Awaited<ReturnType<typeof connect>> }> => {
    const state = path.join(tempDir(), 's');
    const app = start(file, { socket: true, env: { XDG_STATE_HOME: state } });
    await app.settle();
    return { app, editor: await connect(path.join(state, 'terminal-markdown-render', `${app.pid}.sock`)) };
  };
  const [still, busy] = [await open(), await open()];
  // Both somewhere in the middle, so that a scroll either way would show.
  for (const { app, editor } of [still, busy]) {
    app.wheel(500, 400, 'down', 10);
    await expect.poll(() => editor.received.at(-1)?.line ?? 0, { timeout: 3000 }).toBeGreaterThan(1);
  }
  const before = await still.app.settle();
  const said = still.editor.received.length;
  const line = busy.editor.received.at(-1)!.line!;

  // What the neighbour gets: the wheel, keys that scroll, and a line from an editor.
  busy.app.wheel(500, 400, 'down', 20);
  for (const key of ['down', 'space', 'a', 'enter']) busy.app.press(key);
  await expect.poll(() => busy.editor.received.at(-1)?.line, { timeout: 3000 }).toBeGreaterThan(line);
  busy.editor.send({ file, line: 3 });
  // What its own terminal says while the reader works elsewhere, and what is no scroll.
  still.app.move(300, 300);
  still.app.send('\x1b[O\x1b[I');
  still.app.resize(100, 40);
  still.app.signal('SIGWINCH');
  await sleep(1000);

  expect((await still.app.settle()).rgba.equals(before.rgba), 'the page has not moved').toBe(true);
  expect(still.editor.received.slice(said), 'it told no editor of a scroll').toEqual([]);

  // It does scroll for its own terminal.
  still.app.wheel(500, 400, 'down', 5);
  await expect.poll(() => still.editor.received.length, { timeout: 3000 }).toBeGreaterThan(said);
});

// The calls that let a Mac program see the input of others. The Electron app had a helper that used them.
test('the binary has none of the calls that watch input of the whole machine', () => {
  const program = fs.readFileSync(binary());
  for (const call of ['CGEventTapCreate', 'CGEventSourceCounterForEventType', 'addGlobalMonitorForEvents', 'IOHIDManager', '/dev/input']) {
    expect(program.includes(call), call).toBe(false);
  }
});
