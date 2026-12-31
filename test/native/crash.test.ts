import { describe, expect, test } from 'vitest';

import { document, start, within } from './harness.ts';

describe.each([{ terminal: 'a tty', socket: false }, { terminal: 'a socket', socket: true }])('on $terminal', ({ socket }) => {
  test.each(['SIGABRT', 'SIGSEGV', 'SIGBUS'] as const)('%s gives the terminal back', async (name) => {
    const app = start(document('notes.md', '# Notes\n'), { socket });
    await app.settle();
    const before = app.output().length;
    app.signal(name);
    await within(app.exited, 5000, `an end after ${name}`);
    await expect.poll(() => app.output().slice(before), { timeout: 1000 }).toMatch(/\x1b\[\?1049l/);
  });
});
