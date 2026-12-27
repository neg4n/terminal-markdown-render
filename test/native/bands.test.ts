import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { sleep, start, tempDir } from './harness.ts';
import type { Frame } from '../e2e/support/terminal.ts';
import type { App } from './harness.ts';
import { slowPage } from './slow-page.ts';
import { BLUE, boxes, firstLink, inkBox, middle } from './pixels.ts';

// The band presenter moves what the terminal already holds on a scroll and sends only the rows it does not have. With
// TMDR_VERIFY_BANDS=1 the binary composes the bands it believes the terminal shows and compares them with a whole
// snapshot before and after every diff frame; this reads those lines from its frame log.

const long = (title: string) =>
  `# ${title}\n\n` +
  Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\nParagraph ${i + 1}, with [a link](#part-${i + 1}).`).join('\n\n') +
  '\n';

function files(): { a: string; log: string } {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'a.md'), `[Go to page B](b.md)\n\n${long('Page A')}`);
  fs.writeFileSync(path.join(dir, 'b.md'), long('Page B'));
  return { a: path.join(dir, 'a.md'), log: path.join(dir, 'frames.log') };
}

// Down and up in separate bursts, so that each makes frames of its own. Waits until the page has said where the last one
// left it and the app has taken its snapshot of that: on a busy machine one of them can take longer than `settle` waits.
async function scrollAbout(app: App, log: string): Promise<void> {
  const ticks = lines(log, 'wheel').length + 26;
  for (let i = 0; i < 8; i++) {
    app.wheel(500, 400, 'down', 2);
    await sleep(60);
  }
  for (let i = 0; i < 5; i++) {
    app.wheel(500, 400, 'up', 2);
    await sleep(60);
  }
  await expect
    .poll(
      () => {
        const all = fs.readFileSync(log, 'utf8').split('\n');
        const answer = all.findLastIndex((line) => line.includes(' wheel-answer ') && line.endsWith(' pending=0'));
        const later = all.slice(answer + 1);
        const snapshot = later.some((line) => / (kind|of)=(settle|trailing) /.test(line));
        return lines(log, 'wheel').length === ticks && answer >= 0 && snapshot && !later.some((line) => line.includes(' wheel '));
      },
      { timeout: 8000, message: 'the snapshot that follows the last answer of the page' },
    )
    .toBe(true);
}

function lines(log: string, word: string): string[] {
  return fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((line) => line.split(' ')[1] === word);
}

const field = (line: string, key: string) => Number(new RegExp(`\\b${key}=(-?[0-9.]+)`).exec(line)?.[1]);

function expectBandsRight(log: string): void {
  const checks = lines(log, 'verify');
  expect(checks.length, 'verify lines').toBeGreaterThan(0);
  for (const line of checks) {
    // What the model says the terminal shows is what its bands compose, always.
    expect(field(line, 'model'), line).toBe(0);
    expect(field(line, 'missing'), line).toBe(0);
    // After a frame, and before the settle that follows scroll frames, the terminal shows the page.
    if (line.includes(' after-') || line.includes(' before-settle')) expect(field(line, 'rows'), line).toBe(0);
  }
  const scrolls = lines(log, 'frame').filter((line) => line.includes('kind=scroll'));
  expect(scrolls.length, 'scroll frames').toBeGreaterThan(3);
}

test.each([
  { name: 'one document, the outline button floating over the text', follow: false },
  { name: 'two documents, the header pinned', follow: true },
])('scrolling with bands shows what a whole frame would: $name', async ({ follow }) => {
  const run = async (flat: boolean) => {
    const { a, log } = files();
    const app = start(a, { terminal: 'light', env: { TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log, ...(flat ? { TMDR_FLAT: '1' } : {}) } });
    if (follow) {
      const link = firstLink(await app.settle());
      app.click(link.x, link.y);
      await expect.poll(() => app.terminal.title(), { timeout: 3000 }).toBe('b.md');
      // Off the link, so no hover changes the page.
      app.move(990, 790);
    }
    await app.settle();
    await scrollAbout(app, log);
    const settled = await app.settle();
    return { settled, log };
  };
  const bands = await run(false);
  expectBandsRight(bands.log);
  const flat = await run(true);
  expect(bands.settled.rgba.equals(flat.settled.rgba), 'the same pixels as whole frames').toBe(true);
});

// A whole snapshot falls due while the page still owes the answer to the first wheel call, which says where it scrolled
// to. WebKit takes the snapshot after that scroll. Its rows were once kept as those of the offset before it, and shown
// again when the scroll came back.
test('a snapshot taken before the page says where it scrolled leaves no rows for a later scroll', async () => {
  const { a, log } = files();
  const app = start(a, { terminal: 'light', env: { TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log, ...slowPage({ wheel: 1, ms: 400 }) } });
  const link = firstLink(await app.settle());
  const said = lines(log, 'dirt').length;
  // The hover makes the page paint, and a snapshot follows 100 ms later.
  app.move(link.x, link.y);
  await expect.poll(() => lines(log, 'dirt').length, { timeout: 2000, interval: 5 }).toBeGreaterThan(said);
  app.wheel(500, 400, 'down', 2);
  await expect.poll(() => lines(log, 'wheel-answer').length, { timeout: 3000 }).toBe(1);
  expect(lines(log, 'frame').some((line) => field(line, 'snap') > 200), 'a snapshot that waited for the page').toBe(true);

  // Off the text, so no hover changes the page.
  app.move(990, 790);
  await scrollAbout(app, log);
  await app.settle();
  expectBandsRight(log);
});

// The pointer goes from one paragraph to the next between the ticks, so the page keeps saying what a hover changed. Such
// a message can be older than the ticks the screen already shows, and the offset in it with them.
test('a hover the page reports during a scroll does not take the screen back', async () => {
  const { a, log } = files();
  const app = start(a, { terminal: 'light', env: { TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log } });
  await app.settle();
  for (let i = 0; i < 60; i++) {
    app.move(120, 100 + (i % 8) * 80);
    app.wheel(120, 100 + (i % 8) * 80, 'down', 1);
    await sleep(6);
  }
  await app.settle();

  const offsets = lines(log, 'frame')
    .map((line) => field(line, 'sy'))
    .filter((sy) => !Number.isNaN(sy));
  expect(lines(log, 'dirt').filter((line) => line.includes('"kind":"rows"')).length, 'hover messages').toBeGreaterThan(10);
  expect(offsets.filter((sy, i) => sy < Number(offsets[i - 1])), 'offsets below the one before').toEqual([]);
  const page = /"sy":([0-9.]+)/.exec(lines(log, 'wheel-answer').at(-1) ?? '')?.[1];
  expect(offsets.at(-1), 'the last frame and the page').toBe(Number(page));
});

// Rows past the screen are taken before a scroll shows them (packages/tmdr-native/ahead.blood). TMDR_AHEAD=1 asks for that with
// inline images too, the only medium the fake terminal reads.
describe('rows taken ahead of the scroll', () => {
  const env = { TMDR_VERIFY_BANDS: '1', TMDR_AHEAD: '1' };
  const strips = (log: string) => lines(log, 'ahead');
  // No strip for a while: the window around the screen is full.
  const filled = async (log: string) => {
    let seen = -1;
    await expect
      .poll(
        async () => {
          await sleep(200);
          const now = strips(log).length;
          const same = now > 0 && now === seen;
          seen = now;
          return same;
        },
        { timeout: 8000 },
      )
      .toBe(true);
  };

  test('a tick over them only moves images, and nothing on the screen changes while they are taken', async () => {
    const { a, log } = files();
    const app = start(a, { terminal: 'light', env: { ...env, TMDR_PERF_LOG: log } });
    await app.settle();
    const recording = app.record();
    const before = await app.settle();
    await filled(log);
    for (const frame of recording.stop()) expect(frame.rgba.equals(before.rgba), 'the screen while strips are taken').toBe(true);

    // The page went to each strip and back, and said nothing of it.
    const all = fs.readFileSync(log, 'utf8').split('\n').map((line) => line.split(' ')[1]);
    expect(all.slice(all.indexOf('ahead'))).not.toContain('dirt');

    await scrollAbout(app, log);
    const settled = await app.settle();

    expectBandsRight(log);
    const scrolls = lines(log, 'frame').filter((line) => line.includes('kind=scroll'));
    for (const line of scrolls) expect(field(line, 'uploads'), line).toBe(0);
    expect(lines(log, 'ahead-failed')).toEqual([]);

    const flat = files();
    const other = start(flat.a, { terminal: 'light', env: { TMDR_FLAT: '1', TMDR_PERF_LOG: flat.log } });
    await other.settle();
    await scrollAbout(other, flat.log);
    expect(settled.rgba.equals((await other.settle()).rgba), 'the same pixels as whole frames').toBe(true);
  });

  test('a save throws them away, so a scroll right after it shows the new text', async () => {
    const { a, log } = files();
    const app = start(a, { terminal: 'light', env: { ...env, TMDR_PERF_LOG: log } });
    await app.settle();
    await filled(log);

    // The change is below the screen, where the scroll goes: no row on it differs.
    fs.writeFileSync(a, fs.readFileSync(a, 'utf8').replace(/Paragraph ([6-9]|1[0-9]),/g, 'CHANGED PARAGRAPH $1,'));
    await expect.poll(() => lines(log, 'dirt').some((line) => line.includes('"kind":"change"')), { timeout: 3000 }).toBe(true);
    await sleep(60);
    const settles = lines(log, 'verify').length;
    app.wheel(500, 400, 'down', 14);
    await app.settle();

    const after = lines(log, 'verify').slice(settles);
    expect(after.length).toBeGreaterThan(0);
    for (const line of after) if (line.includes(' before-settle')) expect(field(line, 'rows'), line).toBe(0);
  });
});

// 1010 pixels are no whole number of CSS pixels at four pixels each, as an odd width is none at two. Such a pane once
// had no whole scale, so every tick was a resampled whole frame.
test('a pane whose width is no whole number of CSS pixels scrolls with bands too', async () => {
  const { a, log } = files();
  const app = start(a, { terminal: 'light', size: { cols: 101, rows: 40 }, env: { PIXEL_DISPLAY_SCALE: '4', TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log } });
  await app.settle();
  await scrollAbout(app, log);
  await app.settle();
  expectBandsRight(log);
});

// The page says which rows a hover or a popover changes, and the frame is a snapshot of those rows only.
describe('part frames', () => {
  const parts = (log: string) => lines(log, 'frame').filter((line) => / (kind|of)=part /.test(line));

  // The first heading is right below the link. The mark that links to it shows only while the pointer is over it.
  const heading = (page: Frame): [number, number] => [firstLink(page).x, firstLink(page).y + 110];

  test('a hover over a heading is a frame of its rows, the same as a whole frame', async () => {
    const run = async (flat: boolean) => {
      const { a, log } = files();
      const app = start(a, { terminal: 'light', env: { TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log, ...(flat ? { TMDR_FLAT: '1' } : {}) } });
      const page = await app.settle();
      app.move(...heading(page));
      const over = await app.waitForFrame((frame) => !frame.rgba.equals(page.rgba), 2000);
      const settled = await app.settle();
      return { page, over, settled, log };
    };
    const bands = await run(false);
    const flat = await run(true);

    expect(bands.settled.rgba.equals(flat.settled.rgba), 'the same pixels as whole frames').toBe(true);
    expect(bands.over.rgba.equals(bands.settled.rgba), 'the first frame of the hover shows all of it').toBe(true);
    const [part] = parts(bands.log);
    expect(part, 'a part frame').toBeDefined();
    expect(field(part!, 'px') / 4 / bands.page.width, part).toBeLessThan(120);
  });

  test('a hover that ended off the screen does not come back with its rows', async () => {
    const { a, log } = files();
    const app = start(a, { terminal: 'light', env: { TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log } });
    app.move(...heading(await app.settle()));
    await expect.poll(() => parts(log).length, { timeout: 2000 }).toBeGreaterThan(0);
    await app.settle();

    app.wheel(990, 790, 'down', 6);
    await app.settle();
    app.move(990, 780);
    await app.settle();
    const seen = lines(log, 'verify').length;
    app.wheel(990, 790, 'up', 6);
    await app.settle();

    const after = lines(log, 'verify').slice(seen).filter((line) => line.includes(' before-settle'));
    expect(after.length, 'settles after the way back').toBeGreaterThan(0);
    for (const line of after) expect(field(line, 'rows'), line).toBe(0);
  });

  test('typing into the outline filter ends in what a whole frame would show', async () => {
    const run = async (flat: boolean) => {
      const { a, log } = files();
      const app = start(a, { terminal: 'light', env: { TMDR_VERIFY_BANDS: '1', TMDR_PERF_LOG: log, ...(flat ? { TMDR_FLAT: '1' } : {}) } });
      const page = await app.settle();
      const button = middle(inkBox(page, { left: page.width - 80, right: page.width - 1, top: 0, bottom: 79 })!);
      app.click(button.x, button.y);
      await app.waitForFrame((frame) => boxes(frame, BLUE).length > 0, 3000);
      app.move(100, 780);
      await app.settle();
      for (const key of ['3', '3', 'backspace'] as const) {
        app.press(key);
        await app.settle();
      }
      return { settled: await app.settle(), log };
    };
    const bands = await run(false);
    const flat = await run(true);
    expect(parts(bands.log).length, 'part frames').toBeGreaterThan(1);
    for (const line of lines(bands.log, 'verify')) if (line.includes(' after-')) expect(field(line, 'rows'), line).toBe(0);
    expect(bands.settled.rgba.equals(flat.settled.rgba), 'the same pixels as whole frames').toBe(true);
  });
});
