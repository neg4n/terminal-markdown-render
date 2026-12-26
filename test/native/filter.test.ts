import { expect, test } from 'vitest';

import type { Frame } from '../e2e/support/terminal.ts';
import { document, sleep, start, within } from './harness.ts';
import type { App } from './harness.ts';
import { BLUE, boxes, inkBox, middle } from './pixels.ts';

// The outline shows its filter field from eight headings on.
const HEADINGS = `# Guide\n\n${Array.from({ length: 9 }, (_, i) => `## Section ${i + 1}\n\nSome text.`).join('\n\n')}\n`;

// The outline button, alone in the top right corner.
function outlineButton(page: Frame): { x: number; y: number } {
  const button = inkBox(page, { left: page.width - 80, right: page.width - 1, top: 0, bottom: 79 });
  expect(button, 'the outline button').toBeDefined();
  return middle(button!);
}

async function openOutline(app: App): Promise<Frame> {
  const page = await app.settle();
  const { x, y } = outlineButton(page);
  app.click(x, y);
  await app.waitForFrame((frame) => !frame.rgba.equals(page.rgba), 3000);
  return app.settle();
}

// Opens the outline, clicks into its filter and types q there.
async function typeIntoFilter(): Promise<App> {
  const app = start(document('guide.md', HEADINGS), { terminal: 'light' });
  // The ring around the focused field is the first blue on the page. The click goes there, so that the binary asks
  // about the focus when the field already has it.
  const [ring] = boxes(await openOutline(app), BLUE);
  expect(ring, 'the focused filter field').toBeDefined();
  const field = middle(ring!);
  app.click(field.x, field.y);
  const outline = await app.settle();
  app.press('q');
  // The q went into the field, which narrows the list.
  await app.waitForFrame((frame) => !frame.rgba.equals(outline.rgba), 3000);
  return app;
}

test("q typed into the outline's filter is text, not quit", async () => {
  const app = await typeIntoFilter();

  await sleep(500);
  expect(app.terminal.exitCode(), 'still running').toBeUndefined();
});

// A bug in the binary: it asks the page whether a field has the focus before WebKit has taken the focus from the
// field that escape hides, and does not ask again, so the first q afterwards goes to the page. A second q quits.
test.fails('q quits after escape has closed the filter', async () => {
  const app = await typeIntoFilter();

  app.press('escape');
  await app.settle();
  app.press('q');

  expect(await within(app.exited, 1500, 'an exit after q')).toBe(0);
});

// A bug in the binary: it asks about the focus when the button is released, and the question can overtake the click
// that opens the outline, so q quits from the focused field. It happens when input is queued, as on a busy machine;
// the clicks on the empty margin keep the queue long.
test.fails('q typed into the filter right after the outline opens is text, not quit', async () => {
  const app = start(document('guide.md', HEADINGS), { terminal: 'light' });
  const { x, y } = outlineButton(await app.settle());

  for (let i = 0; i < 40; i++) app.click(500, 700);
  const page = await app.settle();
  for (let i = 0; i < 40; i++) app.click(500, 700);
  app.click(x, y);
  await app.waitForFrame((frame) => !frame.rgba.equals(page.rgba), 3000);
  const outline = await app.settle();
  app.press('q');

  await app.waitForFrame((frame) => !frame.rgba.equals(outline.rgba), 3000);
  await sleep(500);
  expect(app.terminal.exitCode(), 'still running').toBeUndefined();
});
