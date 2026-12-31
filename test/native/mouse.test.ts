import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { CELL } from '../e2e/support/terminal.ts';
import { sleep, start, tempDir, within } from './harness.ts';
import type { App } from './harness.ts';
import { BLUE, boxes, middle } from './pixels.ts';

// A mouse in a browser can open menus and start drags, which are the system's own on macOS and wait for the real mouse.
// A preview has no window to show them in: they would hold it still for good.

const SGR = { left: 0, middle: 1, right: 2, ctrl: 16, drag: 32 };

const PICTURE = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#00f"/></svg>';

function open(): App {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'blue.svg'), PICTURE);
  fs.writeFileSync(path.join(dir, 'b.md'), '# Page B\n');
  fs.writeFileSync(path.join(dir, 'a.md'), '# Page A\n\n[Go to page B](b.md) and more text\n\n![blue](blue.svg)\n');
  return start(path.join(dir, 'a.md'), { terminal: 'light' });
}

const report = (button: number, x: number, y: number, end: 'M' | 'm') =>
  `\x1b[<${button};${Math.floor(x / CELL.width) + 1};${Math.floor(y / CELL.height) + 1}${end}`;

const clicks = (button: number) => (x: number, y: number) => [report(button, x, y, 'M'), report(button, x, y, 'm')];

test.each([
  ['a right click', clicks(SGR.right)],
  ['a click with ctrl', clicks(SGR.ctrl)],
  ['a middle click', clicks(SGR.middle)],
  [
    'a drag',
    (x: number, y: number) => [
      report(SGR.left, x, y, 'M'),
      ...[1, 2, 3, 4, 5, 6].map((step) => report(SGR.drag, x + step * 20, y + step * 20, 'M')),
      report(SGR.left, x + 120, y + 120, 'm'),
    ],
  ],
] as const)('%s on a link and on an image leaves the preview running', async (_, reports) => {
  const app = open();
  const found = boxes(await app.settle(), BLUE);
  expect(found).toHaveLength(2);

  for (const { x, y } of found.map(middle)) {
    for (const bytes of reports(x, y)) {
      app.send(bytes);
      await sleep(60);
    }
  }
  await sleep(300);
  const before = app.terminal.frames;
  app.resize(60, 20);

  await app.waitForFrame(() => app.terminal.frames > before, 3000);
  app.press('q');
  expect(await within(app.exited, 3000, 'an exit after q')).toBe(0);
});

test('cmd+a selects the whole page', async () => {
  const app = open();
  const before = await app.settle();

  app.send('\x1b[97;9u');

  await app.waitForFrame((frame) => !frame.rgba.equals(before.rgba), 3000);
});
