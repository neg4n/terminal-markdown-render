import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from './support/fixtures.ts';
import type { Preview } from './support/fixtures.ts';
import type { Background } from './support/terminal.ts';

const KITCHEN_SINK = fs.readFileSync(path.join(import.meta.dirname, 'documents', 'kitchen-sink.md'), 'utf8');

function openKitchenSink(preview: Preview, background: Background = 'dark') {
  preview.write('kitchen-sink.md', KITCHEN_SINK);
  return preview.open('kitchen-sink.md', { background, cols: 100, rows: 100 });
}

test('every kind of block renders as what it is', async ({ preview, screen }) => {
  await openKitchenSink(preview);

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
    await openKitchenSink(preview, background);
    // The page arrives first; the diagram and the code colours follow. Code is coloured on the GPU, and a machine
    // without WebGPU, such as a headless Linux runner, shows it plain.
    await expect(screen.getByRole('img', 'Mermaid diagram')).toBeVisible();
    const webgpu = await electron.evaluate(({ app }) => {
      const status = app.getGPUFeatureStatus();
      return 'webgpu' in status && status.webgpu === 'enabled';
    });
    if (webgpu) {
      await expect(electron.locator('pre .t-keyword').first(), 'the code block is coloured').toBeAttached();
    }

    await expect(screen).toHaveScreenshot(`kitchen-sink-${background}.png`);
  });
}
