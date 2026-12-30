import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import { describe, expect, onTestFinished, test } from 'vitest';

import type { Frame } from '../e2e/support/terminal.ts';
import { gif, png, webp } from './films.ts';
import type { Colour, Film } from './films.ts';
import { sleep, start, tempDir } from './harness.ts';
import type { App, StartOptions } from './harness.ts';
import { boxes, firstLink } from './pixels.ts';

// WebKit plays an animated image and tells the page nothing of it. The page finds which images are animated, and the
// app looks at the rows of those on the screen.

const RED: Colour = [220, 0, 0];
const GREEN: Colour = [0, 160, 0];
const MOVING: Film = { width: 200, height: 60, ms: 100, frames: [RED, GREEN] };
const STILL: Film = { ...MOVING, frames: [RED] };

const isRed = (r: number, g: number, b: number) => r > 180 && g < 60 && b < 60;
const isGreen = (r: number, g: number, b: number) => g > 120 && r < 60 && b < 60;

const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n');

function open(name: string, image: Buffer, text = `![film](${name})\n\n${paragraphs}\n`, options: StartOptions = {}): { app: App; log: string } {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, name), image);
  fs.writeFileSync(path.join(dir, 'a.md'), text);
  fs.writeFileSync(path.join(dir, 'b.md'), '[Back](a.md)\n');
  const log = path.join(dir, 'frames.log');
  return { app: start(path.join(dir, 'a.md'), { terminal: 'light', env: { TMDR_PERF_LOG: log }, ...options }), log };
}

/** The frames that reach the terminal, and the snapshots the app takes, while nothing is done for `ms`. */
async function idle(app: App, log: string, ms: number): Promise<{ frames: Frame[]; snapshots: number }> {
  const snapshots = () => fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.split(' ')[1] === 'frame').length;
  const recording = app.record();
  const before = snapshots();
  await sleep(ms);
  return { frames: recording.stop(), snapshots: snapshots() - before };
}

const colour = (frame: Frame) => (boxes(frame, isRed).length > 0 ? 'red' : boxes(frame, isGreen).length > 0 ? 'green' : 'none');

const shows = (app: App) => app.waitForFrame((frame) => colour(frame) !== 'none');

function turns(frames: readonly Frame[]): number {
  const seen = frames.map(colour);
  return seen.filter((now, i) => i > 0 && now !== seen[i - 1]).length;
}

const FORMATS = [
  { format: 'GIF', name: 'film.gif', encode: gif },
  { format: 'APNG', name: 'film.png', encode: png },
  { format: 'WebP', name: 'film.webp', encode: webp },
] as const;

describe.each(FORMATS)('$format', ({ name, encode }) => {
  test('an animated image in view moves by itself', async () => {
    const { app, log } = open(name, encode(MOVING));
    await shows(app);
    await sleep(500);

    const { frames } = await idle(app, log, 2000);

    // Twenty in two seconds; a busy machine shows fewer.
    expect(turns(frames)).toBeGreaterThan(8);
  });

  test('a still image gets no frame and no snapshot', async () => {
    const { app, log } = open(name, encode(STILL));
    await shows(app);
    await sleep(1000);

    expect(await idle(app, log, 1500)).toEqual({ frames: [], snapshots: 0 });
  });
});

test('an animated image stops costing anything once it is scrolled away, and moves again when it is back', async () => {
  const { app, log } = open('film.gif', gif(MOVING));
  await shows(app);

  app.wheel(500, 400, 'down', 20);
  await app.waitForFrame((frame) => colour(frame) === 'none', 3000);
  await sleep(1000);
  expect(await idle(app, log, 1500)).toEqual({ frames: [], snapshots: 0 });

  app.wheel(500, 400, 'up', 20);
  await shows(app);
  await sleep(500);
  expect(turns((await idle(app, log, 2000)).frames)).toBeGreaterThan(8);
});

test('an animated image that a scroll cuts in half shows one frame of it at a time', async () => {
  const { app, log } = open('film.gif', gif(MOVING), `Above.\n\n![film](film.gif)\n\n${paragraphs}\n`);
  await shows(app);
  app.wheel(500, 400, 'down', 2);
  await sleep(700);

  const { frames } = await idle(app, log, 1500);

  expect(turns(frames)).toBeGreaterThan(5);
  for (const frame of frames) expect(boxes(frame, isRed).length + boxes(frame, isGreen).length).toBe(1);
});

// Every frame there is one whole image.
test('an animated image moves inside tmux', async () => {
  const { app, log } = open('film.gif', gif(MOVING), undefined, { tmux: true });
  await shows(app);
  await sleep(500);

  expect(turns((await idle(app, log, 2000)).frames)).toBeGreaterThan(8);
});

test('an animated image moves in a page that comes back from the history', async () => {
  const { app, log } = open('film.gif', gif(MOVING), `[Go to page B](b.md)\n\n![film](film.gif)\n`);
  const link = firstLink(await shows(app));
  app.click(link.x, link.y);
  await expect.poll(() => app.terminal.title(), { timeout: 3000 }).toBe('b.md');
  await app.settle();

  app.press('o', ['ctrl']);
  await expect.poll(() => app.terminal.title(), { timeout: 3000 }).toBe('a.md');
  await shows(app);
  await sleep(500);

  expect(turns((await idle(app, log, 2000)).frames)).toBeGreaterThan(8);
});

// An image of another site shows in any case, but only the site can allow a page to read its bytes. GitHub's raw files,
// shields.io and Wikimedia do.
test.each([
  { site: 'allows', headers: { 'access-control-allow-origin': '*' }, moves: true },
  { site: 'does not allow', headers: {}, moves: false },
])('an animated image of a site that $site other pages to read it: moves $moves', async ({ headers, moves }) => {
  const server = http.createServer((_request, response) => response.writeHead(200, { 'content-type': 'image/gif', ...headers }).end(gif(MOVING)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as AddressInfo;
  const { app, log } = open('unused.gif', gif(STILL), `![film](http://127.0.0.1:${port}/film)\n`);
  await shows(app);
  await sleep(1000);

  const { frames, snapshots } = await idle(app, log, 2000);

  if (moves) expect(turns(frames)).toBeGreaterThan(8);
  else expect(snapshots).toBe(0);
});
