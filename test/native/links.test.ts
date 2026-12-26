import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { sleep, start, tempDir } from './harness.ts';
import type { App } from './harness.ts';
import { openStub } from './open-stub.ts';
import { boxes, BLUE, firstLink, RED } from './pixels.ts';

// A light page, so that a link's blue and a caution box's red are told from the text.
const open = (file: string, env?: Readonly<Record<string, string>>) => start(file, { terminal: 'light', env });

const title = (app: App, name: string) => expect.poll(() => app.terminal.title(), { timeout: 3000 }).toBe(name);

function pages(): string {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'a.md'), '# Page A\n\n[Go to page B](b.md)\n');
  fs.writeFileSync(path.join(dir, 'b.md'), '# Page B\n\nNothing links from here.\n');
  return path.join(dir, 'a.md');
}

const filler = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => `Paragraph ${from + i}.`).join('\n\n');

function page(name: string, text: string): string {
  const file = path.join(tempDir(), name);
  fs.writeFileSync(file, text);
  return file;
}

async function clickLink(app: App): Promise<void> {
  const link = firstLink(await app.settle());
  app.click(link.x, link.y);
}

test('a click on a link to another document shows that document', async () => {
  const app = open(pages());
  const before = await app.settle();
  await title(app, 'a.md');

  await clickLink(app);

  await title(app, 'b.md');
  await app.waitForFrame((frame) => !frame.rgba.equals(before.rgba), 3000);
});

describe('after following a link', () => {
  test.each([
    { older: ['o', 'ctrl'], newer: ['i', 'ctrl'], name: 'ctrl+o and ctrl+i' },
    { older: ['left', 'alt'], newer: ['right', 'alt'], name: 'alt+left and alt+right' },
  ] as const)('$name go back and forward', async ({ older, newer }) => {
    const app = open(pages());
    await clickLink(app);
    await title(app, 'b.md');

    await app.settle();
    app.press(older[0], [older[1]]);
    await title(app, 'a.md');

    await app.settle();
    app.press(newer[0], [newer[1]]);
    await title(app, 'b.md');
  });
});

test('a link to a heading of the same document scrolls there and keeps the title', async () => {
  const app = open(
    page(
      'long.md',
      `# Top\n\n[Jump to the end](#the-end)\n\n${filler(1, 30)}\n\n## The end\n\n> [!CAUTION]\n> Reached.\n\n${filler(31, 30)}\n`,
    ),
  );
  const before = await app.settle();
  await title(app, 'long.md');
  expect(boxes(before, RED), 'the target is out of sight').toEqual([]);

  await clickLink(app);

  const after = await app.waitForFrame((frame) => boxes(frame, RED).length > 0, 3000);
  expect(boxes(after, RED)[0]!.top).toBeLessThan(after.height / 3);
  await app.settle();
  expect(app.terminal.title()).toBe('long.md');
});

test('a click on an https link leaves the page where it is and opens the URL outside', async () => {
  const stub = openStub();
  const app = open(page('links.md', '# Links\n\n[Example](https://example.invalid/docs)\n'), stub.env);
  const before = await app.settle();
  await title(app, 'links.md');
  // Without the stub the click would open the real browser.
  expect(stub.covers(app.pid), 'the stub for opening URLs is in the binary').toBe(true);

  await clickLink(app);

  await expect.poll(() => stub.opened(), { timeout: 3000 }).toEqual(['https://example.invalid/docs']);
  await sleep(300);
  expect(app.terminal.title()).toBe('links.md');
  // The same link in the same place: the same page.
  expect(boxes(await app.settle(), BLUE)).toEqual(boxes(before, BLUE));
});
