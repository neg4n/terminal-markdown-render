import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { sleep, start, tempDir } from './harness.ts';
import type { App } from './harness.ts';
import { openStub } from './open-stub.ts';
import { boxes, BLUE, firstLink, middle, RED } from './pixels.ts';
import type { Frame } from '../e2e/support/terminal.ts';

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

// A step to another document holds the picture until that document is ready. Within one document nothing gets ready, so
// the picture stood still for the 3 s that end a hold nobody ends.
test.each([
  { older: ['o', 'ctrl'], newer: ['i', 'ctrl'], name: 'ctrl+o and ctrl+i' },
  { older: ['left', 'alt'], newer: ['right', 'alt'], name: 'alt+left and alt+right' },
] as const)('$name between two places of one document show at once', async ({ older, newer }) => {
  const app = open(page('long.md', `# Top\n\n[Jump to the end](#the-end)\n\n${filler(1, 60)}\n\n## The end\n\n> [!CAUTION]\n> Reached.\n`));
  await clickLink(app);
  await app.waitForFrame((frame) => boxes(frame, RED).length > 0, 3000);
  await app.settle();

  app.press(older[0], [older[1]]);
  await app.waitForFrame((frame) => boxes(frame, RED).length === 0, 1500);
  await app.settle();

  app.press(newer[0], [newer[1]]);
  await app.waitForFrame((frame) => boxes(frame, RED).length > 0, 1500);
});

// A document is shown once it is ready: its tabs drawn and its scroll offset in place, as Chromium holds the last frame
// until the next document paints. Before, the page WebKit kept in its page cache showed for a frame, then the same page
// served again with a header, then the header's tabs.
describe('moving between documents shows each one once', () => {
  const linkBelowHeader = (frame: Frame) => {
    const link = boxes(frame, BLUE).find((box) => box.top > 120);
    expect(link, 'a link below the header').toBeDefined();
    return middle(link!);
  };
  const lines = (count: number, link: string) =>
    Array.from({ length: count }, (_, i) => (i % 5 === 4 ? `[Link to ${link}](${link})` : `Paragraph ${i + 1}.`)).join('\n\n');

  test('a link, then ctrl+o and ctrl+i', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'a.md'), `# Page A\n\n${lines(60, 'b.md')}\n`);
    fs.writeFileSync(path.join(dir, 'b.md'), `# Page B\n\n${lines(60, 'a.md')}\n`);
    const app = open(path.join(dir, 'a.md'));
    await app.settle();
    app.wheel(500, 400, 'down', 6);

    // The pointer rests on the link first, so its hover shows before the click.
    const link = xy(linkBelowHeader(await app.settle()));
    app.move(...link);
    const moves: readonly [string, () => Promise<void>, string][] = [
      ['the link', async () => app.click(...link), 'b.md'],
      ['ctrl+o', async () => app.press('o', ['ctrl']), 'a.md'],
      ['ctrl+i', async () => app.press('i', ['ctrl']), 'b.md'],
    ];
    for (const [move, make, name] of moves) {
      await app.settle();
      const recording = app.record();
      await make();
      await title(app, name);
      const last = await app.settle(500);
      const frames = recording.stop();
      const others = frames.filter((frame) => !frame.rgba.equals(last.rgba));
      expect(others.length, `frames after ${move} that differ from the one it settles on`).toBe(0);
    }
  });
});

const xy = ({ x, y }: { x: number; y: number }): [number, number] => [x, y];
