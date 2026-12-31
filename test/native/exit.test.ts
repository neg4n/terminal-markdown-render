import { describe, expect, test } from 'vitest';

import { document, start, within } from './harness.ts';
import type { App } from './harness.ts';

// What puts the terminal back in order: the keyboard flags popped, the cursor shown, the main screen, and every image
// deleted (a Kitty graphics command with a=d and d=A).
const RESET = {
  'CSI <u': /\x1b\[<u/,
  'CSI ?25h': /\x1b\[\?25h/,
  'CSI ?1049l': /\x1b\[\?1049l/,
  'delete all images': /\x1b_G(?=[^;\x1b]*a=d)(?=[^;\x1b]*d=A)[^;\x1b]*\x1b\\/,
};

const missing = (output: string) =>
  Object.entries(RESET)
    .filter(([, sequence]) => !sequence.test(output))
    .map(([name]) => name);

const WAYS: readonly { name: string; code: number; stop: (app: App) => void }[] = [
  { name: 'q', code: 0, stop: (app) => app.press('q') },
  { name: 'ctrl+c', code: 0, stop: (app) => app.press('c', ['ctrl']) },
  { name: 'SIGTERM', code: 143, stop: (app) => app.signal('SIGTERM') },
  { name: 'SIGHUP', code: 129, stop: (app) => app.signal('SIGHUP') },
  { name: 'SIGINT', code: 130, stop: (app) => app.signal('SIGINT') },
];

describe.each([{ terminal: 'a tty', socket: false }, { terminal: 'a socket', socket: true }])('on $terminal', ({ socket }) => {
  test.each(WAYS)('$name exits with $code and resets the terminal', async ({ name, code, stop }) => {
    const app = start(document('notes.md', '# Notes\n'), { socket });
    await app.settle();
    const before = app.output().length;

    stop(app);

    expect(await within(app.exited, 5000, `an exit after ${name}`)).toBe(code);
    await expect.poll(() => missing(app.output().slice(before)), { timeout: 1000 }).toEqual([]);
  });
});
