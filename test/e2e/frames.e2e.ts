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

for (const [background, bright] of [['dark', false], ['light', true]] as const) {
  test(`a ${background} terminal gets a ${background} page`, async ({ preview }) => {
    preview.write('notes.md', '# Notes\n');
    const terminal = await preview.open('notes.md', { background });
    // A corner of the frame, away from the text.
    const brightness = () => {
      const [r, g, b] = terminal.frame()?.pixel(4, 4) ?? [NaN, NaN, NaN];
      return (r + g + b) / 3;
    };

    if (bright) await expect.poll(brightness).toBeGreaterThan(200);
    else await expect.poll(brightness).toBeLessThan(50);
  });
}
