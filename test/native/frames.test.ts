import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

import { describe, expect, test } from 'vitest';

import { CELL } from '../e2e/support/terminal.ts';
import type { Frame } from '../e2e/support/terminal.ts';
import type { App, StartOptions } from './harness.ts';
import { document, sleep, start, within } from './harness.ts';
import { inkBox } from './pixels.ts';

const size = ({ width, height }: Frame) => ({ width, height });
const pane = (cols: number, rows: number) => ({ width: cols * CELL.width, height: rows * CELL.height });

test('frames fill the terminal, and the next frame after a resize has the new size', async () => {
  const app = start(document('notes.md', '# Notes\n'), { size: { cols: 100, rows: 40 } });
  expect(size(await app.settle())).toEqual(pane(100, 40));

  const before = app.terminal.frames;
  app.resize(60, 20);

  expect(size(await app.waitForFrame(() => app.terminal.frames > before, 3000))).toEqual(pane(60, 20));
});

describe.each([
  { terminal: 'light', bright: true },
  { terminal: 'dark', bright: false },
] as const)('a $terminal terminal', ({ terminal, bright }) => {
  test(`gets a ${terminal} page`, async () => {
    const app = start(document('notes.md', '# Notes\n'), { terminal });

    // A corner of the frame, away from the text.
    const [r, g, b] = (await app.settle()).pixel(4, 4);
    const brightness = (r + g + b) / 3;

    if (bright) expect(brightness).toBeGreaterThan(200);
    else expect(brightness).toBeLessThan(50);
  });
});

// pixel's makeTheme puts its own colours in place of those a terminal does not report: a dark page, as in Electron.
test('a terminal that answers no colour query gets the dark page pixel falls back to', async () => {
  const app = start(document('notes.md', '# Notes\n'), { answersColours: false });

  const [r, g, b] = (await app.settle()).pixel(4, 4);

  expect([r, g, b]).toEqual([30, 32, 38]);
});

// A lone ESC that nothing follows for a moment is the escape key, but not while the terminal still owes replies: there
// it is the start of a reply that the next read completes.
test('replies cut after their ESC still give the page the terminal\'s colours', async () => {
  const app = start(document('notes.md', '# Notes\n'), { pauseInReplies: 60 });

  const [r, g, b] = (await app.settle()).pixel(4, 4);

  expect([r, g, b]).toEqual([0x0d, 0x11, 0x17]);
});

test("the window title is the file's name", async () => {
  const app = start(document('release notes.md', '# Notes\n'));
  await app.waitForFrame();

  await expect.poll(() => app.terminal.title(), { timeout: 2000 }).toBe('release notes.md');
});

// Editors save in one of two ways, and a watch can see one and miss the other.
const SAVES: readonly { how: string; save: (file: string, text: string) => void }[] = [
  { how: 'writing into the file', save: (file, text) => fs.writeFileSync(file, text) },
  {
    how: 'renaming a new file over it',
    save: (file, text) => {
      fs.writeFileSync(`${file}.new`, text);
      fs.renameSync(`${file}.new`, file);
    },
  },
];

test.each(SAVES)('a save by $how shows in a new frame within a second', async ({ save }) => {
  const file = document('notes.md', '# Before the save\n\nThe same text.\n');
  const app = start(file);
  const before = await app.settle();

  save(file, '# AFTER THE SAVE, A LONGER HEADING\n\nThe same text.\n');

  await app.waitForFrame((frame) => !frame.rgba.equals(before.rgba), 1000);
});

// The pty takes about a kilobyte that nobody reads. A frame waits for the rest of its room without using the CPU, and
// the app neither quits nor loses the frame.
test('a terminal that reads nothing for a while costs no CPU, and gets the frame once it reads again', async () => {
  const file = document('notes.md', '# Before the save\n');
  const app = start(file);
  const before = await app.settle();

  app.pause();
  fs.writeFileSync(file, '# AFTER THE SAVE, A LONGER HEADING\n');
  await sleep(500);
  const spent = app.cpuMs();
  await sleep(1500);
  expect(app.cpuMs() - spent).toBeLessThan(500);

  app.resume();
  await app.waitForFrame((frame) => !frame.rgba.equals(before.rgba), 2000);
});

// While a write waits for the terminal the main loop does not run, so the signal has to end the wait itself.
describe('a signal while the terminal reads nothing', () => {
  // An app that waits for the terminal to take a frame.
  async function stuck(options: StartOptions = {}): Promise<App> {
    const file = document('notes.md', `# Before\n${'text\n\n'.repeat(400)}`);
    const app = start(file, options);
    await app.settle();
    app.pause();
    for (let i = 0; i < 12; i++) {
      app.wheel(300, 300, 'down', 3);
      await sleep(40);
    }
    fs.writeFileSync(file, `# After\n${'other\n\n'.repeat(400)}`);
    await sleep(700);
    return app;
  }

  // The pty reports no exit while nobody reads it: the process table says whether the app is gone.
  const gone = (pid: number) => expect.poll(() => ps('stat=', '-p', String(pid)), { timeout: 3000 }).toMatch(/^Z?$/);

  test.each([
    { signal: 'SIGTERM', code: 143 },
    { signal: 'SIGHUP', code: 129 },
  ] as const)('$signal ends the app', async ({ signal, code }) => {
    const app = await stuck();
    process.kill(app.pid, signal);
    await gone(app.pid);
    app.resume();
    expect(await within(app.exited, 2000, 'the exit code')).toBe(code);
  });

  test('the shell gets its terminal back once that reads again', async () => {
    const app = await stuck({ fromShell: true });
    const pid = Number(ps('ppid=,pid=', '-ax').split('\n').map((line) => line.trim().split(/\s+/)).find(([parent]) => parent === String(app.pid))?.[1]);
    process.kill(pid, 'SIGTERM');
    await gone(pid);
    app.resume();
    await within(app.exited, 2000, 'the shell to end');
    // The cursor shown and the main screen back.
    expect(app.output().slice(-200)).toContain('\x1b[?25h\x1b[?1049lexit=143');
  });
});

function ps(columns: string, ...which: readonly string[]): string {
  return spawnSync('ps', ['-o', columns, ...which], { encoding: 'utf8' }).stdout.trim();
}

test('the text of the page grows with the text of the terminal', async () => {
  const app = start(document('notes.md', '# Notes\n'), { size: { cols: 100, rows: 40 } });
  const before = await app.settle();
  const height = (frame: Frame) => {
    const ink = inkBox(frame, { left: 0, right: frame.width - 1, top: 0, bottom: frame.height - 1 })!;
    return ink.bottom - ink.top;
  };

  // Cells half as high again, as after cmd and plus.
  app.send(`\x1b[6;${CELL.height * 1.5};${CELL.width * 1.5}t`);

  const after = await app.waitForFrame((frame) => frame.width === before.width * 1.5, 3000);
  expect(height(after) / height(before)).toBeCloseTo(1.5, 1);
});
