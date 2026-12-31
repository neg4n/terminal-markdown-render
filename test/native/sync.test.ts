import path from 'node:path';

import { expect, test } from 'vitest';

import { connect } from './editor.ts';
import { document, sleep, start, tempDir } from './harness.ts';
import type { App } from './harness.ts';
import { boxes, RED } from './pixels.ts';

const paragraphs = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`);
const TARGET = '> [!CAUTION]\n> The editor is here.';
const TEXT = `${['# Notes', ...paragraphs.slice(0, 30), TARGET, ...paragraphs.slice(30)].join('\n\n')}\n`;
const TARGET_LINE = TEXT.split('\n').indexOf('> [!CAUTION]') + 1;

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
