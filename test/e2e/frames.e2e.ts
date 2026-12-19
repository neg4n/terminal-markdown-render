import { CELL } from './support/terminal.ts';
import { expect, test } from './support/fixtures.ts';

test('frames fill the terminal, and the next frame after a resize has the new size', async ({ preview }) => {
  preview.write('notes.md', '# Notes\n');
  const terminal = await preview.open('notes.md', { cols: 100, rows: 40 });
  const size = () => {
    const frame = terminal.frame();
    return frame && { width: frame.width, height: frame.height };
  };

  await expect.poll(size).toEqual({ width: 100 * CELL.width, height: 40 * CELL.height });

  terminal.resize(60, 20);

  await expect.poll(size).toEqual({ width: 60 * CELL.width, height: 20 * CELL.height });
});
