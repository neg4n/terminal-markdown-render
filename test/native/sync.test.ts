import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { expect, onTestFinished, test } from 'vitest';

import { document, sleep, start, tempDir } from './harness.ts';
import type { App } from './harness.ts';
import { boxes, RED } from './pixels.ts';

// The editor's side of scroll sync, as lua/terminal-markdown-render/init.lua speaks it: JSON lines over the preview's
// socket. {"file"} says which file the preview shows, {"file", "line"} which source line is at the top of a view.

interface Message {
  readonly file: string;
  readonly line?: number;
}

const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`);
const TARGET = '> [!CAUTION]\n> The editor is here.';
const TEXT = `${['# Notes', ...paragraphs.slice(0, 30), TARGET, ...paragraphs.slice(30)].join('\n\n')}\n`;
const TARGET_LINE = TEXT.split('\n').indexOf('> [!CAUTION]') + 1;

async function connect(socket: string): Promise<{ received: Message[]; send(message: Message): void }> {
  await expect.poll(() => fs.existsSync(socket), { timeout: 5000, message: `a socket at ${socket}` }).toBe(true);
  const client = net.createConnection(socket);
  onTestFinished(() => {
    client.destroy();
  });
  const received: Message[] = [];
  let pending = '';
  client.setEncoding('utf8');
  client.on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) received.push(JSON.parse(line) as Message);
  });
  await new Promise<void>((resolve, reject) => {
    client.once('connect', resolve);
    client.once('error', reject);
  });
  return { received, send: (message) => client.write(`${JSON.stringify(message)}\n`) };
}

async function editing(): Promise<{ app: App; file: string; editor: Awaited<ReturnType<typeof connect>> }> {
  const file = document('notes.md', TEXT);
  const state = path.join(tempDir(), 's');
  const app = start(file, { terminal: 'light', env: { XDG_STATE_HOME: state } });
  await app.settle();
  const editor = await connect(path.join(state, 'terminal-markdown-render', `${app.pid}.sock`));
  await expect.poll(() => editor.received, { timeout: 3000 }).toEqual([{ file }]);
  return { app, file, editor };
}

test('a line from the editor scrolls the preview to it', async () => {
  const { app, file, editor } = await editing();
  const top = await app.settle();
  expect(boxes(top, RED), 'the line is out of sight').toEqual([]);

  editor.send({ file, line: TARGET_LINE });

  const scrolled = await app.waitForFrame((frame) => boxes(frame, RED).length > 0, 3000);
  expect(boxes(scrolled, RED)[0]!.top).toBeLessThan(scrolled.height / 3);
});

test('a line for another file does not scroll the preview', async () => {
  const { app, file, editor } = await editing();
  const top = await app.settle();

  editor.send({ file: `${file}.other`, line: TARGET_LINE });
  await sleep(500);
  expect((await app.settle()).rgba.equals(top.rgba), 'the page has not moved').toBe(true);

  // The same line for this file does scroll, so the preview was listening.
  editor.send({ file, line: TARGET_LINE });
  await app.waitForFrame((frame) => boxes(frame, RED).length > 0, 3000);
});

test('a scroll in the preview tells the editor the line at its top', async () => {
  const { app, file, editor } = await editing();

  app.wheel(500, 400, 'down', 10);

  await expect.poll(() => editor.received.at(-1)?.line ?? 0, { timeout: 3000 }).toBeGreaterThan(1);
  expect(editor.received.at(-1)!.file).toBe(file);
  expect(editor.received.at(-1)!.line).toBeLessThan(TARGET_LINE);

  app.wheel(500, 400, 'up', 20);

  await expect.poll(() => editor.received.at(-1)?.line, { timeout: 3000 }).toBe(1);
});
