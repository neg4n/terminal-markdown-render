import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, test } from 'vitest';

import { sleep, start, tempDir } from './harness.ts';
import type { App } from './harness.ts';
import { firstLink } from './pixels.ts';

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

// Down and up in separate bursts, so that each makes frames of its own.
async function scrollAbout(app: App): Promise<void> {
  for (let i = 0; i < 8; i++) {
    app.wheel(500, 400, 'down', 2);
    await sleep(60);
  }
  for (let i = 0; i < 5; i++) {
    app.wheel(500, 400, 'up', 2);
    await sleep(60);
  }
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
    await scrollAbout(app);
    const settled = await app.settle();
    return { settled, log };
  };
  const bands = await run(false);
  expectBandsRight(bands.log);
  const flat = await run(true);
  expect(bands.settled.rgba.equals(flat.settled.rgba), 'the same pixels as whole frames').toBe(true);
});

// Rows past the screen are taken before a scroll shows them (native/ahead.blood). TMDR_AHEAD=1 asks for that with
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

    await scrollAbout(app);
    const settled = await app.settle();

    expectBandsRight(log);
    const scrolls = lines(log, 'frame').filter((line) => line.includes('kind=scroll'));
    for (const line of scrolls) expect(field(line, 'uploads'), line).toBe(0);
    expect(lines(log, 'ahead-failed')).toEqual([]);

    const flat = files();
    const other = start(flat.a, { terminal: 'light', env: { TMDR_FLAT: '1' } });
    await other.settle();
    await scrollAbout(other);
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
  await scrollAbout(app);
  await app.settle();
  expectBandsRight(log);
});
