import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from './support/fixtures.ts';
import type { Electron, Preview } from './support/fixtures.ts';
import type { Background } from './support/terminal.ts';

const KITCHEN_SINK = fs.readFileSync(path.join(import.meta.dirname, 'documents', 'kitchen-sink.md'), 'utf8');

// The page arrives first; code colours and the diagram follow as they are ready.
async function openKitchenSink(preview: Preview, electron: Electron, background: Background = 'dark') {
  preview.write('kitchen-sink.md', KITCHEN_SINK);
  await preview.open('kitchen-sink.md', { background, cols: 100, rows: 100 });
  await expect(electron.locator('pre .t-keyword').first(), 'the code block is coloured').toBeAttached();
}

test('every kind of block renders as what it is', async ({ preview, electron, screen }) => {
  await openKitchenSink(preview, electron);

  await expect(screen.getByRole('cell', 'Kitchen sink'), 'front matter is a table').toBeVisible();
  await expect(screen.getByRole('img', 'Mermaid diagram')).toBeVisible();
  await expect(screen.getByText('Warning')).toBeVisible();
  await expect(screen.getByRole('columnheader', 'Colour')).toBeVisible();
  await expect(screen.getByRole('cell', 'Banana')).toBeVisible();
  await expect(screen.getByRole('listitem').filter({ hasText: 'Write the tests' }).getByRole('checkbox')).toBeChecked();
  await expect(screen.getByRole('listitem').filter({ hasText: 'Ship them' }).getByRole('checkbox')).not.toBeChecked();

  await screen.getByRole('link', '1').tap();
  await expect(screen.getByText('Footnotes come last.')).toBeInViewport();
});

for (const background of ['dark', 'light'] as const) {
  test(`the kitchen sink looks right on a ${background} terminal`, { tags: ['visual'] }, async ({ preview, electron, screen }) => {
    await openKitchenSink(preview, electron, background);
    await expect(screen.getByRole('img', 'Mermaid diagram')).toBeVisible();

    await expect(screen).toHaveScreenshot(`kitchen-sink-${background}.png`);
  });
}
